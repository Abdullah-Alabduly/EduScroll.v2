import crypto from 'node:crypto';
import type {
  CanonicalVideo,
  FeedRecommendationDTO,
  SourceAnalysis,
} from '../../src/shared/contracts.ts';
import { uuidv7 } from '../../src/shared/contracts.ts';
import { resolveVideoIsVertical } from '../../src/shared/video-orientation.ts';
import {
  type AdaptiveFeedConfig,
  type AdaptiveTransitionNotification,
  applyExplicitModeTransition,
  buildBehavioralProfile,
  buildInterestDiscoveryQueries,
  DEFAULT_ADAPTIVE_CONFIG,
  deriveDocumentProfileFromAnalysis,
  type DocumentProfile,
  type FeedMode,
  type FeedSessionState,
  type FeedTransitionReason,
  passesInterestLanguageGate,
  processDocumentBatchAdaptive,
  rankWithContextualDiversity,
  type RecommendationEventInput,
  resolveDiversityWeight,
  resolveLanguagePreferenceMode,
  type ScoreBreakdown,
  type ScoredCandidate,
  scoreAndRankInterestCandidates,
  scoreDocumentCandidate,
  STRICT_MAX_VIDEO_DURATION_SECONDS,
  type UserPreferenceProfile,
  validateCandidateBatch,
} from '../../src/shared/recommendation/index.ts';
import { store } from '../store.ts';
import {
  buildDocumentDiscoveryQueries,
  buildDocumentEmbeddingText,
  buildVideoEmbeddingText,
  discoveryGateway,
  embeddingProvider,
} from './recommendation-providers.ts';
import { logStructured, redactSensitiveText } from './shared.ts';
import {
  type InterestPreferenceCacheContext,
  videoDiscoveryProvider,
} from './video-discovery.ts';

export interface AdaptiveFeedItemDTO extends FeedRecommendationDTO {
  score100: number;
  finalRankingScore: number;
  diversityPenalty: number;
  breakdown: ScoreBreakdown;
  matchType: ScoredCandidate['matchType'];
  semanticSource: ScoredCandidate['semanticSource'];
  confidence: number;
  reasons: string[];
  reasonsAr: string[];
  sourceMode: 'DOCUMENT_MODE' | 'INTEREST_MODE';
}

export interface AdaptiveFeedResponsePayload {
  mode: FeedMode;
  feedSession: FeedSessionState;
  activeDocumentSessionId: string | null;
  activeDocumentTopic: string | null;
  activeDocumentTitle: string | null;
  canReturnToDocument: boolean;
  items: AdaptiveFeedItemDTO[];
  notification: AdaptiveTransitionNotification | null;
  providerStatus: {
    youtubeConfigured: boolean;
    embeddingsConfigured: boolean;
    quotaMode: string;
  };
  hasMore: boolean;
  nextPage: number;
}

interface PreparedInterestFallbackEntry {
  items: ScoredCandidate[];
  cachedAt: number;
  preferenceSignature: string;
}

const preparedInterestFallbackCache = new Map<string, PreparedInterestFallbackEntry>();
const FALLBACK_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_FALLBACK_CACHE_ENTRIES = 500;

/**
 * Computes a deterministic signature of all interest-driving user preferences so any
 * change in language, specialization, topics, difficulty, or duration invalidates
 * prepared fallback items immediately.
 */
export function computeInterestPreferenceSignature(preferences: UserPreferenceProfile): string {
  const languageMode = resolveLanguagePreferenceMode(
    preferences.contentPreferences.preferredLanguages,
  );
  const normalizedList = (list: string[]) =>
    Array.from(new Set(list.map((s) => s.normalize('NFC').trim().toLowerCase()).filter(Boolean)))
      .sort()
      .join(',');

  return [
    `lang=${languageMode}`,
    `spec=${preferences.academicSpecialization.normalize('NFC').trim().toLowerCase()}`,
    `diff=${preferences.contentPreferences.preferredDifficulty}`,
    `dur=${preferences.contentPreferences.maxDurationSeconds}`,
    `interests=${normalizedList(preferences.selectedInterests)}`,
    `topics=${normalizedList(preferences.preferredLearningTopics)}`,
    `excluded=${normalizedList(preferences.excludedTopics)}`,
  ].join('|');
}

/**
 * Immediately invalidates the prepared Interest Mode fallback cache for a user
 * (or all users when omitted) whenever interest settings are updated.
 */
export function invalidatePreparedInterestFallbackCache(userId?: string): void {
  if (typeof userId === 'string' && userId.trim()) {
    preparedInterestFallbackCache.delete(userId);
    return;
  }
  preparedInterestFallbackCache.clear();
}

export function hasPreparedInterestFallbackCache(userId: string): boolean {
  return preparedInterestFallbackCache.has(userId);
}

function setBoundedInterestFallbackCache(
  userId: string,
  items: ScoredCandidate[],
  preferenceSignature: string,
): void {
  const now = Date.now();
  if (preparedInterestFallbackCache.size >= MAX_FALLBACK_CACHE_ENTRIES) {
    for (const [k, entry] of preparedInterestFallbackCache) {
      if (now - entry.cachedAt >= FALLBACK_CACHE_TTL_MS) {
        preparedInterestFallbackCache.delete(k);
      }
    }
    while (preparedInterestFallbackCache.size >= MAX_FALLBACK_CACHE_ENTRIES) {
      const oldestKey = preparedInterestFallbackCache.keys().next().value;
      if (!oldestKey) break;
      preparedInterestFallbackCache.delete(oldestKey);
    }
  }
  preparedInterestFallbackCache.set(userId, { items, cachedAt: now, preferenceSignature });
}

function computeFallbackHash(title: string, analysis: SourceAnalysis): string {
  return crypto
    .createHash('sha256')
    .update(`${title}|${analysis.topic}|${analysis.concepts.join(',')}`)
    .digest('hex');
}

function getPreferredLocale(userId: string): 'en' | 'ar' {
  return store.findUserById(userId)?.preferredLocale ?? 'en';
}

/**
 * Retrieves an existing cached DocumentProfile by contentHash or builds & caches a new one
 * (optionally generating a real gemini-embedding-2 vector when configured).
 */
export async function ensureDocumentProfile(
  contentHash: string | null,
  title: string,
  analysis: SourceAnalysis,
  prerequisites: string[] = [],
): Promise<DocumentProfile> {
  const hash = contentHash?.trim() || computeFallbackHash(title, analysis);
  const cached = store.getDocumentProfileByHash(hash);

  if (cached) {
    // If cached profile lacks an embedding and embedding provider is now configured, opportunistically enrich it
    if (!cached.profile.embedding && embeddingProvider.isConfigured()) {
      const vec = await embeddingProvider.embedText(buildDocumentEmbeddingText(cached.profile));
      if (vec) {
        const enriched: DocumentProfile = {
          ...cached.profile,
          embedding: vec,
          embeddingModel: embeddingProvider.getModelName(),
        };
        return store.upsertDocumentProfile(enriched, cached.analysis ?? analysis);
      }
    }
    return cached.profile;
  }

  const baseProfile = deriveDocumentProfileFromAnalysis(hash, analysis, {
    prerequisites,
    confidence: 0.9,
  });

  let embedding: number[] | null = null;
  let embeddingModel: string | null = null;
  if (embeddingProvider.isConfigured()) {
    const vec = await embeddingProvider.embedText(buildDocumentEmbeddingText(baseProfile));
    if (vec) {
      embedding = vec;
      embeddingModel = embeddingProvider.getModelName();
    }
  }

  return store.upsertDocumentProfile(
    {
      ...baseProfile,
      embedding,
      embeddingModel,
    },
    analysis,
  );
}

/**
 * Loads cached video embeddings from SQLite and opportunistically embeds missing videos
 * using gemini-embedding-2 (bounded per batch so quota stays protected; never fakes vectors).
 */
async function resolveVideoEmbeddings(videos: CanonicalVideo[]): Promise<Map<string, number[]>> {
  const ids = videos.map((v) => v.id);
  const existing = store.getVideoEmbeddingsMap(ids);

  if (!embeddingProvider.isConfigured()) {
    return existing;
  }

  const missing = videos.filter((v) => !existing.has(v.id)).slice(0, 12);
  if (missing.length === 0) return existing;

  const texts = missing.map(buildVideoEmbeddingText);
  const vectors = await embeddingProvider.embedTexts(texts);
  const model = embeddingProvider.getModelName();

  for (let i = 0; i < missing.length; i++) {
    const vec = vectors[i];
    if (vec && vec.length > 0) {
      store.upsertVideoEmbedding(missing[i].id, model, vec);
      existing.set(missing[i].id, vec);
    }
  }

  return existing;
}

function toAdaptiveFeedItemDTO(
  userId: string,
  sessionId: string,
  rankPosition: number,
  scored: ScoredCandidate,
  locale: 'en' | 'ar',
): AdaptiveFeedItemDTO {
  const primaryReason =
    locale === 'ar'
      ? scored.reasonsAr[0] || scored.reasons[0] || ''
      : scored.reasons[0] || scored.reasonsAr[0] || '';

  return {
    id: `rec-${scored.sourceMode.toLowerCase()}-${scored.video.id}`,
    sessionId,
    rankPosition,
    scoreFinal: Number((scored.finalRankingScore / 100).toFixed(4)),
    scoreBase: Number((scored.score / 100).toFixed(4)),
    feedbackDelta: Number((-scored.diversityPenalty / 100).toFixed(4)),
    relevanceScore: Number((scored.score / 100).toFixed(4)),
    matchedConcept: scored.matchedConcept || scored.matchedTopic,
    reasonShort: primaryReason,
    isFallbackLanguage: scored.isFallbackLanguage,
    video: {
      ...scored.video,
      isVertical:
        typeof scored.video.isVertical === 'boolean'
          ? scored.video.isVertical
          : resolveVideoIsVertical(scored.video),
    },
    viewerState: store.getViewerState(userId, scored.video.id),
    score100: scored.score,
    finalRankingScore: scored.finalRankingScore,
    diversityPenalty: scored.diversityPenalty,
    breakdown: scored.breakdown,
    matchType: scored.matchType,
    semanticSource: scored.semanticSource,
    confidence: scored.confidence,
    reasons: scored.reasons,
    reasonsAr: scored.reasonsAr,
    sourceMode: scored.sourceMode,
  };
}

function persistTransitionIfChanged(
  userId: string,
  feedSessionId: string,
  fromMode: FeedMode,
  toMode: FeedMode,
  reason: FeedTransitionReason | null,
  metrics: { averageRelevance: number; candidateCount: number },
  notification: AdaptiveTransitionNotification | null,
): void {
  if (fromMode === toMode || !reason) return;

  store.recordFeedModeTransition({
    id: notification?.transitionId ?? uuidv7(),
    feedSessionId,
    userId,
    fromMode,
    toMode,
    reason,
    batchAvgRelevance: metrics.candidateCount > 0 ? metrics.averageRelevance : null,
    candidateCount: metrics.candidateCount,
    notificationEn: notification?.messageEn ?? null,
    notificationAr: notification?.messageAr ?? null,
  });

  store.recordVideoInteraction({
    userId,
    eventType: 'FEED_MODE_CHANGED',
    metadata: {
      fromMode,
      toMode,
      reason,
      avgRelevance: metrics.averageRelevance,
    },
  });

  logStructured('info', 'recommendation.feed_mode_transition', {
    userId,
    fromMode,
    toMode,
    reason,
    batchAvgRelevance: metrics.averageRelevance,
    candidateCount: metrics.candidateCount,
  });
}

/**
 * Syncs feed_sessions cleanly when a document session starts analyzing, finishes, or fails.
 */
export function notifyDocumentPipelineStatus(
  userId: string,
  documentSessionId: string,
  stage: 'ANALYZING' | 'READY' | 'FAILED',
): void {
  try {
    const current = store.getFeedSessionForUser(userId);
    if (stage === 'ANALYZING') {
      const target: FeedMode = 'DOCUMENT_ANALYZING';
      const result = applyExplicitModeTransition(current, target, 'DOCUMENT_UPLOAD_STARTED', {
        activeDocumentSessionId: documentSessionId,
      });
      store.upsertFeedSession(result.nextState);
      persistTransitionIfChanged(
        userId,
        result.nextState.id,
        result.fromMode,
        result.toMode,
        result.reason,
        result.metrics,
        null,
      );
      return;
    }

    if (stage === 'READY') {
      const result = applyExplicitModeTransition(current, 'DOCUMENT_MODE', 'DOCUMENT_READY', {
        activeDocumentSessionId: documentSessionId,
      });
      store.upsertFeedSession(result.nextState);
      persistTransitionIfChanged(
        userId,
        result.nextState.id,
        result.fromMode,
        result.toMode,
        result.reason,
        result.metrics,
        null,
      );
      return;
    }

    // FAILED -> transition back to INTEREST_MODE without breaking feed usability
    if (current.currentMode === 'DOCUMENT_ANALYZING') {
      const result = applyExplicitModeTransition(
        current,
        'INTEREST_MODE',
        'DOCUMENT_ANALYSIS_FAILED',
      );
      store.upsertFeedSession(result.nextState);
      persistTransitionIfChanged(
        userId,
        result.nextState.id,
        result.fromMode,
        result.toMode,
        result.reason,
        result.metrics,
        null,
      );
    }
  } catch (err) {
    logStructured('warn', 'recommendation.pipeline_state_sync_skipped', {
      userId,
      documentSessionId,
      stage,
      error: redactSensitiveText(err instanceof Error ? err.message : 'unknown', 180),
    });
  }
}

/**
 * Builds & ranks an independent Interest Mode feed (works with 0 uploaded documents).
 * Combines real YouTube discovery (when configured) with real previously-cached <=120s videos
 * in SQLite. Never fabricates video results.
 */
export async function buildInterestFeedForUser(
  userId: string,
  options: {
    page?: number;
    limit?: number;
    existingExternalVideoIds?: Set<string>;
    clientSeenExternalVideoIds?: Set<string>;
    followedChannels?: string[];
    surface?: 'reels' | 'home';
    dailySeed?: string;
    preferRecent?: boolean;
    allowNetwork?: boolean;
  } = {},
): Promise<{
  scored: ScoredCandidate[];
  items: AdaptiveFeedItemDTO[];
  providerConfigured: boolean;
  quotaMode: string;
  hasMore: boolean;
  nextPage: number;
  dailyDateKey: string;
}> {
  const page = Math.max(1, Math.floor(options.page ?? 1));
  const limit = Math.min(30, Math.max(1, Math.floor(options.limit ?? 5)));
  const surface: 'reels' | 'home' = options.surface === 'home' ? 'home' : 'reels';
  const preferRecent = options.preferRecent !== false;
  const dailyDateKey =
    options.dailySeed && /^\d{4}-\d{2}-\d{2}/.test(options.dailySeed)
      ? options.dailySeed.slice(0, 10)
      : new Date().toISOString().slice(0, 10);
  const effectiveDailySeed = options.dailySeed
    ? `${options.dailySeed}:${userId}:${surface}`
    : `${dailyDateKey}:${userId}:${surface}`;

  const preferences = store.getUserPreferences(userId);
  const feedbackHistory = store.getUserFeedbackHistory(userId);
  const interactions = store.listVideoInteractions(userId, 250);
  const behavioralProfile = buildBehavioralProfile(interactions, feedbackHistory);
  const maxDuration = Math.min(
    STRICT_MAX_VIDEO_DURATION_SECONDS,
    preferences.contentPreferences.maxDurationSeconds,
  );
  const languageMode = resolveLanguagePreferenceMode(
    preferences.contentPreferences.preferredLanguages,
  );
  const preferredLanguage: 'en' | 'ar' =
    languageMode === 'ar'
      ? 'ar'
      : languageMode === 'en'
        ? 'en'
        : (preferences.contentPreferences.preferredLanguages[0] ?? 'en');
  const preferenceContext: InterestPreferenceCacheContext = {
    languageMode,
    specialization: preferences.academicSpecialization,
    difficulty: preferences.contentPreferences.preferredDifficulty,
    maxDurationSeconds: maxDuration,
  };
  const locale = getPreferredLocale(userId);

  // Merge persisted backend seen history with client-synced seen history
  const dbSeenIds = store.listSeenExternalVideoIds(userId, 1000);
  const combinedSeenIds = new Set<string>(dbSeenIds);
  if (options.clientSeenExternalVideoIds) {
    for (const id of options.clientSeenExternalVideoIds) {
      if (id) combinedSeenIds.add(id);
    }
  }
  const likedVideoIds = new Set<string>(store.listLikedExternalVideoIds(userId, 500));
  const savedVideoIds = new Set<string>(store.listSavedExternalVideoIds(userId, 500));
  const seenHistoryOffset =
    Math.max(store.getSeenHistoryCount(userId), combinedSeenIds.size) + (page - 1) * limit;

  const queries = buildInterestDiscoveryQueries(preferences, page, 4, {
    dailySeed: effectiveDailySeed,
  });
  const existingIds = new Set<string>(options.existingExternalVideoIds ?? []);
  const discoveryExcludeIds = new Set<string>([...existingIds, ...combinedSeenIds]);
  const rawCandidates: Array<{ video: CanonicalVideo; topicHint?: string }> = [];

  const initialQuota = videoDiscoveryProvider.getAggregateQuotaStatus();
  let providerConfigured = initialQuota.providerConfigured;
  let quotaMode: string = initialQuota.mode;

  // Prioritize recently published videos (last 365 days) during discovery
  const publishedAfterIso = preferRecent
    ? new Date(Date.now() - 365 * 86_400_000).toISOString()
    : undefined;

  if (options.allowNetwork !== false && providerConfigured) {
    const discovery = await discoveryGateway.discoverByQueries(queries, {
      maxDurationSeconds: maxDuration,
      existingExternalVideoIds: discoveryExcludeIds,
      maxNetworkCalls: page === 1 ? 2 : 1,
      preferredLanguage,
      languageMode,
      preferenceContext,
      publishedAfter: publishedAfterIso,
      preferRecent,
      preferShorts: true,
      strictVerticalShorts: true,
    });
    providerConfigured = discovery.providerConfigured;
    quotaMode = discovery.quotaMode;

    for (const c of discovery.candidates) {
      if (!resolveVideoIsVertical(c.video)) continue;
      if (!passesInterestLanguageGate(c.video, languageMode)) continue;
      rawCandidates.push({ video: c.video, topicHint: c.matchedConcept });
    }
  }

  // Supplement with real previously cached short vertical YouTube videos matching the user's language gate
  const cachedShortVideos = store
    .listCachedShortVideos(maxDuration, 160)
    .filter(
      (video) =>
        resolveVideoIsVertical(video) && passesInterestLanguageGate(video, languageMode),
    );
  for (const video of cachedShortVideos) {
    rawCandidates.push({ video });
  }

  let scored = scoreAndRankInterestCandidates({
    candidates: rawCandidates,
    preferences,
    feedbackHistory,
    interactions,
    behavioralProfile,
    existingVideoIds: existingIds,
    seenVideoIds: combinedSeenIds,
    likedVideoIds,
    savedVideoIds,
    followedChannels: options.followedChannels,
    dailySeed: effectiveDailySeed,
    surface,
    page,
    seenHistoryOffset,
    preferRecent,
    limit,
  });

  // If recency-restricted search + unseen filter + strict vertical & language gates yielded fewer
  // than `limit` items, rotate to another hybrid Shorts query from the user's SAME selected topics
  // and SAME language (dropping `publishedAfter`) — NEVER falling back to horizontal videos or
  // violating the user's language setting.
  const rotationOffsets = [1, 2, 3];
  for (const offset of rotationOffsets) {
    if (
      scored.length >= limit ||
      options.allowNetwork === false ||
      !providerConfigured ||
      quotaMode === 'CACHE_ONLY'
    ) {
      break;
    }

    const broaderQueries = buildInterestDiscoveryQueries(preferences, page + offset, 2, {
      dailySeed: effectiveDailySeed,
    });
    const broader = await discoveryGateway.discoverByQueries(broaderQueries, {
      maxDurationSeconds: maxDuration,
      existingExternalVideoIds: discoveryExcludeIds,
      maxNetworkCalls: 1,
      preferredLanguage,
      languageMode,
      preferenceContext,
      preferRecent,
      preferShorts: true,
      strictVerticalShorts: true,
    });
    providerConfigured = broader.providerConfigured;
    quotaMode = broader.quotaMode;
    for (const c of broader.candidates) {
      if (!resolveVideoIsVertical(c.video)) continue;
      if (!passesInterestLanguageGate(c.video, languageMode)) continue;
      rawCandidates.push({ video: c.video, topicHint: c.matchedConcept });
    }
    scored = scoreAndRankInterestCandidates({
      candidates: rawCandidates,
      preferences,
      feedbackHistory,
      interactions,
      behavioralProfile,
      existingVideoIds: existingIds,
      seenVideoIds: combinedSeenIds,
      likedVideoIds,
      savedVideoIds,
      followedChannels: options.followedChannels,
      dailySeed: effectiveDailySeed,
      surface,
      page,
      seenHistoryOffset,
      preferRecent,
      limit,
    });
  }

  const items = scored.map((s, idx) =>
    toAdaptiveFeedItemDTO(userId, 'interest-feed', idx + 1, s, locale),
  );

  // Count whether additional unseen cached vertical videos remain even when network quota is in CACHE_ONLY
  const returnedExtIds = new Set(scored.map((s) => s.video.externalVideoId));
  const remainingCachedUnseen = cachedShortVideos.some(
    (v) =>
      resolveVideoIsVertical(v) &&
      passesInterestLanguageGate(v, languageMode) &&
      !existingIds.has(v.externalVideoId) &&
      !combinedSeenIds.has(v.externalVideoId) &&
      !returnedExtIds.has(v.externalVideoId),
  );
  const hasMore = (providerConfigured && quotaMode !== 'CACHE_ONLY') || remainingCachedUnseen;

  return {
    scored,
    items,
    providerConfigured,
    quotaMode,
    hasMore,
    nextPage: page + 1,
    dailyDateKey,
  };
}

export async function prepareInterestFallbackSilently(
  userId: string,
  existingExternalVideoIds: Set<string>,
  options: { allowNetwork?: boolean } = {},
): Promise<ScoredCandidate[]> {
  const preferences = store.getUserPreferences(userId);
  const preferenceSignature = computeInterestPreferenceSignature(preferences);
  const languageMode = resolveLanguagePreferenceMode(
    preferences.contentPreferences.preferredLanguages,
  );
  const maxDuration = Math.min(
    STRICT_MAX_VIDEO_DURATION_SECONDS,
    preferences.contentPreferences.maxDurationSeconds,
  );

  const existing = preparedInterestFallbackCache.get(userId);
  if (existing) {
    const isValidEntry =
      existing.preferenceSignature === preferenceSignature &&
      Date.now() - existing.cachedAt < FALLBACK_CACHE_TTL_MS &&
      existing.items.length >= 2 &&
      existing.items.every(
        (item) =>
          resolveVideoIsVertical(item.video) &&
          passesInterestLanguageGate(item.video, languageMode) &&
          item.video.durationSeconds <= maxDuration,
      );
    if (isValidEntry) {
      return existing.items;
    }
    preparedInterestFallbackCache.delete(userId);
  }

  const built = await buildInterestFeedForUser(userId, {
    page: 1,
    limit: 10,
    existingExternalVideoIds,
    allowNetwork: options.allowNetwork ?? true,
  });
  setBoundedInterestFallbackCache(userId, built.scored, preferenceSignature);
  return built.scored;
}

/**
 * Scores and ranks a set of document candidate videos with strict <= 120s validation,
 * 0-100 scoring formula (real embeddings when configured, transparent fallback otherwise),
 * and contextual sliding-window diversity.
 */
export async function scoreAndRankDocumentVideos(input: {
  userId: string;
  profile: DocumentProfile;
  candidates: Array<{
    video: CanonicalVideo;
    matchedConcept?: string;
    isFallbackLanguage?: boolean;
    llmRelevanceScore?: number;
    llmEducationalSignal?: number;
  }>;
  existingExternalVideoIds?: Set<string>;
  minRelevanceScore?: number;
  limit?: number;
}): Promise<{
  allScored: ScoredCandidate[];
  ranked: ScoredCandidate[];
  rejectedCount: number;
}> {
  const preferences = store.getUserPreferences(input.userId);
  const feedbackHistory = store.getUserFeedbackHistory(input.userId);
  const interactions = store.listVideoInteractions(input.userId, 250);
  const behavioralProfile = buildBehavioralProfile(interactions, feedbackHistory);
  const maxDuration = Math.min(
    STRICT_MAX_VIDEO_DURATION_SECONDS,
    preferences.contentPreferences.maxDurationSeconds,
  );

  const validated = validateCandidateBatch(input.candidates, {
    maxDurationSeconds: maxDuration,
    excludeWatched: preferences.recommendationSettings.excludeWatchedVideos,
    watchedVideoIds: behavioralProfile.watchedVideoIds,
    notInterestedVideoIds: behavioralProfile.notInterestedVideoIds,
    excludedTopics: preferences.excludedTopics,
    existingVideoIds: input.existingExternalVideoIds,
  });

  const videoEmbeddings =
    input.profile.embedding && validated.valid.length > 0
      ? await resolveVideoEmbeddings(validated.valid.map((v) => v.video))
      : new Map<string, number[]>();

  const allScored: ScoredCandidate[] = validated.valid.map((entry) =>
    scoreDocumentCandidate({
      video: entry.video,
      profile: input.profile,
      videoEmbedding: videoEmbeddings.get(entry.video.id) ?? null,
      preferences,
      feedbackHistory,
      interactions,
      llmRelevanceScore: entry.llmRelevanceScore,
      llmEducationalSignal: entry.llmEducationalSignal,
      isFallbackLanguage: entry.isFallbackLanguage,
    }),
  );

  const ranked = rankWithContextualDiversity(allScored, {
    minRelevanceScore: input.minRelevanceScore ?? DEFAULT_ADAPTIVE_CONFIG.minAcceptedRelevanceScore,
    diversityPenaltyWeight: resolveDiversityWeight(preferences.recommendationSettings.diversityLevel),
    excludeWatched: preferences.recommendationSettings.excludeWatchedVideos,
    prerequisites: input.profile.prerequisites,
    behavioralProfile,
    limit: input.limit,
  });

  return {
    allScored,
    ranked,
    rejectedCount: validated.rejected.length,
  };
}

/**
 * Returns the unified adaptive feed for a user in either DOCUMENT_MODE or INTEREST_MODE.
 * Works immediately on first launch with 0 uploaded documents (INTEREST_MODE).
 */
export async function getAdaptiveFeedForUser(
  userId: string,
  options: {
    sessionId?: string;
    requestedMode?: 'DOCUMENT_MODE' | 'INTEREST_MODE';
    conceptFilter?: string;
    limit?: number;
    surface?: 'reels' | 'home';
    dailySeed?: string;
    followedChannels?: string[];
    existingExternalVideoIds?: Set<string>;
    clientSeenExternalVideoIds?: Set<string>;
  } = {},
): Promise<AdaptiveFeedResponsePayload> {
  const locale = getPreferredLocale(userId);
  const preferences = store.getUserPreferences(userId);
  let feedSession = store.getFeedSessionForUser(userId);

  const userSessions = store.listSessionsForUser(userId);
  const targetDocEntry = options.sessionId
    ? userSessions.find((s) => s.session.id === options.sessionId)
    : feedSession.activeDocumentSessionId
      ? userSessions.find((s) => s.session.id === feedSession.activeDocumentSessionId)
      : userSessions.find(
          (s) => s.session.status === 'READY' || s.session.status === 'PARTIAL_DEGRADED',
        );

  const activeDocReady =
    Boolean(targetDocEntry?.session.analysis) &&
    (targetDocEntry?.session.status === 'READY' ||
      targetDocEntry?.session.status === 'PARTIAL_DEGRADED');

  // Resolve effective mode
  let effectiveMode: FeedMode = feedSession.currentMode;
  if (options.requestedMode === 'INTEREST_MODE') {
    effectiveMode = 'INTEREST_MODE';
  } else if (options.requestedMode === 'DOCUMENT_MODE' && activeDocReady && targetDocEntry) {
    effectiveMode = 'DOCUMENT_MODE';
  } else if (!activeDocReady && effectiveMode !== 'DOCUMENT_ANALYZING') {
    effectiveMode = 'INTEREST_MODE';
  }

  if (
    effectiveMode !== feedSession.currentMode ||
    (targetDocEntry && feedSession.activeDocumentSessionId !== targetDocEntry.session.id)
  ) {
    feedSession = store.upsertFeedSession({
      ...feedSession,
      activeDocumentSessionId: targetDocEntry?.session.id ?? feedSession.activeDocumentSessionId,
      currentMode: effectiveMode,
      updatedAt: new Date().toISOString(),
    });
  }

  const aggQuota = videoDiscoveryProvider.getAggregateQuotaStatus();
  const youtubeConfigured = aggQuota.providerConfigured;
  const quotaMode: string = aggQuota.mode;

  // INTEREST_MODE path (works seamlessly with 0 documents or after fallback)
  if (effectiveMode === 'INTEREST_MODE' || !activeDocReady || !targetDocEntry?.session.analysis) {
    const interest = await buildInterestFeedForUser(userId, {
      page: 1,
      limit: options.limit ?? (options.surface === 'home' ? 8 : 5),
      surface: options.surface ?? 'reels',
      dailySeed: options.dailySeed,
      followedChannels: options.followedChannels,
      existingExternalVideoIds: options.existingExternalVideoIds,
      clientSeenExternalVideoIds: options.clientSeenExternalVideoIds,
      preferRecent: true,
    });

    return {
      mode: 'INTEREST_MODE',
      feedSession,
      activeDocumentSessionId: targetDocEntry?.session.id ?? null,
      activeDocumentTopic: targetDocEntry?.session.analysis?.topic ?? null,
      activeDocumentTitle: targetDocEntry?.source.title ?? null,
      canReturnToDocument: activeDocReady,
      items: interest.items,
      notification: null,
      providerStatus: {
        youtubeConfigured: interest.providerConfigured,
        embeddingsConfigured: embeddingProvider.isConfigured(),
        quotaMode: interest.quotaMode,
      },
      hasMore: interest.hasMore,
      nextPage: interest.nextPage,
    };
  }

  // DOCUMENT_MODE / FALLBACK_PREPARING path
  const docSession = targetDocEntry.session;
  const docSource = targetDocEntry.source;
  const profile = await ensureDocumentProfile(
    docSource.contentHash,
    docSource.title,
    docSession.analysis!,
  );

  const storedRecs = store.listRecommendationsForSession(docSession.id);
  const existingCandidates: Array<{
    video: CanonicalVideo;
    matchedConcept?: string;
    isFallbackLanguage?: boolean;
  }> = [];

  for (const rec of storedRecs) {
    if (
      options.conceptFilter &&
      rec.matchedConcept.toLowerCase() !== options.conceptFilter.toLowerCase()
    ) {
      continue;
    }
    const video = store.getVideoById(rec.videoId);
    if (!video) continue;
    existingCandidates.push({
      video,
      matchedConcept: rec.matchedConcept,
      isFallbackLanguage: rec.isFallbackLanguage,
    });
  }

  // Score existing stored videos under strict <= 120s validation and 0-100 scoring
  let scoredResult = await scoreAndRankDocumentVideos({
    userId,
    profile,
    candidates: existingCandidates,
    minRelevanceScore: 0, // Allow initial display of verified <=120s session clips while ranking best first
    limit: options.limit ?? 20,
  });

  // If the stored session had legacy >120s videos and yielded 0 valid <=120s clips, try live strict <=120s discovery once
  if (scoredResult.ranked.length === 0 && youtubeConfigured && quotaMode !== 'CACHE_ONLY') {
    const queries = buildDocumentDiscoveryQueries(profile, {
      page: 1,
      maxQueries: 3,
      conceptFilter: options.conceptFilter,
      preferredLanguages: preferences.contentPreferences.preferredLanguages,
    });
    const discovery = await discoveryGateway.discoverByQueries(queries, {
      maxDurationSeconds: preferences.contentPreferences.maxDurationSeconds,
      maxNetworkCalls: 2,
      preferredLanguage: profile.language === 'ar' ? 'ar' : 'en',
    });

    if (discovery.candidates.length > 0) {
      scoredResult = await scoreAndRankDocumentVideos({
        userId,
        profile,
        candidates: discovery.candidates,
        minRelevanceScore: 0,
        limit: options.limit ?? 20,
      });

      if (scoredResult.ranked.length > 0) {
        store.appendSessionRecommendations(
          docSession.id,
          scoredResult.ranked.map((item) => ({
            videoId: item.video.id,
            scoreBase: Number((item.score / 100).toFixed(4)),
            feedbackDelta: Number((-item.diversityPenalty / 100).toFixed(4)),
            scoreFinal: Number((item.finalRankingScore / 100).toFixed(4)),
            relevanceScore: Number((item.score / 100).toFixed(4)),
            matchedConcept: item.matchedConcept,
            reasonShort:
              locale === 'ar'
                ? item.reasonsAr[0] || item.reasons[0] || ''
                : item.reasons[0] || item.reasonsAr[0] || '',
            isFallbackLanguage: item.isFallbackLanguage,
          })),
        );
      }
    }
  }

  const items = scoredResult.ranked.map((s, idx) =>
    toAdaptiveFeedItemDTO(userId, docSession.id, idx + 1, s, locale),
  );

  return {
    mode: feedSession.currentMode,
    feedSession,
    activeDocumentSessionId: docSession.id,
    activeDocumentTopic: docSession.analysis?.topic ?? null,
    activeDocumentTitle: docSource.title,
    canReturnToDocument: true,
    items,
    notification: null,
    providerStatus: {
      youtubeConfigured,
      embeddingsConfigured: embeddingProvider.isConfigured(),
      quotaMode,
    },
    hasMore: youtubeConfigured && quotaMode !== 'CACHE_ONLY',
    nextPage: 2,
  };
}

/**
 * Adaptive next-batch loader (Sections 12-15):
 * - Fetches the next strict <= 120s multi-angle batch for Document Mode
 * - Evaluates batch relevance via the centralized state machine
 * - Silently prepares Interest Mode fallback during FALLBACK_PREPARING (zero playback interrupt)
 * - Transitions smoothly to INTEREST_MODE after sustained low relevance (3 consecutive batches)
 *   or provider exhaustion, emitting a non-intrusive bilingual notification
 * - In INTEREST_MODE, loads fresh interest batches (and supports return-to-document hysteresis)
 */
export async function loadNextAdaptiveBatchForUser(
  userId: string,
  input: {
    sessionId?: string;
    page?: number;
    conceptFilter?: string;
    existingExternalVideoIds?: string[];
    config?: AdaptiveFeedConfig;
  } = {},
): Promise<{
  mode: FeedMode;
  previousMode: FeedMode;
  transitioned: boolean;
  feedSession: FeedSessionState;
  added: AdaptiveFeedItemDTO[];
  notification: AdaptiveTransitionNotification | null;
  canReturnToDocument: boolean;
  batchMetrics: {
    candidateCount: number;
    acceptedCount: number;
    averageRelevance: number;
  };
  hasMore: boolean;
  nextPage: number;
}> {
  const config = input.config ?? DEFAULT_ADAPTIVE_CONFIG;
  const page = Math.max(1, Math.floor(input.page ?? 1));
  const locale = getPreferredLocale(userId);
  const preferences = store.getUserPreferences(userId);
  const currentState = store.getFeedSessionForUser(userId);
  const previousMode = currentState.currentMode;

  const existingIds = new Set<string>(input.existingExternalVideoIds ?? []);
  const targetSessionId = input.sessionId ?? currentState.activeDocumentSessionId ?? undefined;
  const docSession = targetSessionId ? store.getSessionForUser(userId, targetSessionId) : undefined;
  const docSource = docSession ? store.getSourceById(docSession.sourceId) : undefined;

  if (docSession) {
    for (const rec of store.listRecommendationsForSession(docSession.id)) {
      const v = store.getVideoById(rec.videoId);
      if (v) existingIds.add(v.externalVideoId);
    }
  }

  // If currently in INTEREST_MODE, serve the next Interest Mode batch
  if (currentState.currentMode === 'INTEREST_MODE' || !docSession?.analysis || !docSource) {
    const interest = await buildInterestFeedForUser(userId, {
      page,
      limit: 8,
      existingExternalVideoIds: existingIds,
    });

    return {
      mode: 'INTEREST_MODE',
      previousMode,
      transitioned: false,
      feedSession: currentState,
      added: interest.items,
      notification: null,
      canReturnToDocument: Boolean(docSession?.analysis),
      batchMetrics: {
        candidateCount: interest.scored.length,
        acceptedCount: interest.scored.length,
        averageRelevance:
          interest.scored.length > 0
            ? Number(
                (
                  interest.scored.reduce((acc, s) => acc + s.score, 0) / interest.scored.length
                ).toFixed(2),
              )
            : 0,
      },
      hasMore: interest.hasMore,
      nextPage: interest.nextPage,
    };
  }

  // DOCUMENT_MODE / FALLBACK_PREPARING path
  const profile = await ensureDocumentProfile(
    docSource.contentHash,
    docSource.title,
    docSession.analysis,
  );
  const queries = buildDocumentDiscoveryQueries(profile, {
    page,
    maxQueries: 3,
    conceptFilter: input.conceptFilter,
    preferredLanguages: preferences.contentPreferences.preferredLanguages,
  });

  const discovery = await discoveryGateway.discoverByQueries(queries, {
    maxDurationSeconds: preferences.contentPreferences.maxDurationSeconds,
    existingExternalVideoIds: existingIds,
    maxNetworkCalls: 2,
    preferredLanguage: profile.language === 'ar' ? 'ar' : 'en',
  });

  const providerLimited =
    !discovery.providerConfigured || discovery.quotaMode === 'CACHE_ONLY';

  const scoredBatch = await scoreAndRankDocumentVideos({
    userId,
    profile,
    candidates: discovery.candidates,
    existingExternalVideoIds: existingIds,
    minRelevanceScore: config.minAcceptedRelevanceScore,
    limit: 10,
  });

  // Feed the scored batch through the centralized Adaptive State Machine
  const decision = processDocumentBatchAdaptive({
    state: currentState,
    batchCandidates: scoredBatch.allScored,
    providerLimited,
    documentSessionActive: true,
    adaptiveFallbackEnabled: preferences.recommendationSettings.adaptiveFallbackEnabled,
    config,
  });

  // Silently prepare Interest Mode fallback candidates during FALLBACK_PREPARING or on transition
  let preparedInterest: ScoredCandidate[] = [];
  if (decision.prepareInterestFallback) {
    preparedInterest = await prepareInterestFallbackSilently(userId, existingIds);
  }

  const persistedState = store.upsertFeedSession({
    ...decision.nextState,
    fallbackPreparedCount: preparedInterest.length || decision.nextState.fallbackPreparedCount,
  });

  persistTransitionIfChanged(
    userId,
    persistedState.id,
    decision.fromMode,
    decision.toMode,
    decision.reason,
    decision.metrics,
    decision.notification,
  );

  // If transitioned to INTEREST_MODE, seamlessly serve the prepared Interest Mode items
  if (decision.toMode === 'INTEREST_MODE') {
    const fallbackItems =
      preparedInterest.length > 0
        ? preparedInterest.map((s, idx) =>
            toAdaptiveFeedItemDTO(userId, 'interest-feed', idx + 1, s, locale),
          )
        : (
            await buildInterestFeedForUser(userId, {
              page: 1,
              limit: 8,
              existingExternalVideoIds: existingIds,
            })
          ).items;

    return {
      mode: 'INTEREST_MODE',
      previousMode,
      transitioned: decision.transitioned,
      feedSession: persistedState,
      added: fallbackItems,
      notification: decision.notification,
      canReturnToDocument: true,
      batchMetrics: {
        candidateCount: decision.metrics.candidateCount,
        acceptedCount: decision.metrics.acceptedCount,
        averageRelevance: decision.metrics.averageRelevance,
      },
      hasMore: fallbackItems.length > 0,
      nextPage: 2,
    };
  }

  // Otherwise append valid high-relevance document videos to the session
  const existingCount = store.listRecommendationsForSession(docSession.id).length;
  if (scoredBatch.ranked.length > 0) {
    store.appendSessionRecommendations(
      docSession.id,
      scoredBatch.ranked.map((item) => ({
        videoId: item.video.id,
        scoreBase: Number((item.score / 100).toFixed(4)),
        feedbackDelta: Number((-item.diversityPenalty / 100).toFixed(4)),
        scoreFinal: Number((item.finalRankingScore / 100).toFixed(4)),
        relevanceScore: Number((item.score / 100).toFixed(4)),
        matchedConcept: item.matchedConcept,
        reasonShort:
          locale === 'ar'
            ? item.reasonsAr[0] || item.reasons[0] || ''
            : item.reasons[0] || item.reasonsAr[0] || '',
        isFallbackLanguage: item.isFallbackLanguage,
      })),
    );
  }

  const addedDTOs = scoredBatch.ranked.map((s, idx) =>
    toAdaptiveFeedItemDTO(userId, docSession.id, existingCount + idx + 1, s, locale),
  );

  return {
    mode: persistedState.currentMode,
    previousMode,
    transitioned: decision.transitioned,
    feedSession: persistedState,
    added: addedDTOs,
    notification: decision.notification, // Always null during FALLBACK_PREPARING!
    canReturnToDocument: true,
    batchMetrics: {
      candidateCount: decision.metrics.candidateCount,
      acceptedCount: decision.metrics.acceptedCount,
      averageRelevance: decision.metrics.averageRelevance,
    },
    hasMore: !providerLimited && page < 8,
    nextPage: page + 1,
  };
}

/**
 * Explicit user mode switch between DOCUMENT_MODE and INTEREST_MODE.
 */
export function switchUserFeedMode(
  userId: string,
  targetMode: 'DOCUMENT_MODE' | 'INTEREST_MODE',
  documentSessionId?: string,
): { feedSession: FeedSessionState; transitioned: boolean } {
  const current = store.getFeedSessionForUser(userId);
  const resolvedDocId =
    documentSessionId && store.getSessionForUser(userId, documentSessionId)
      ? documentSessionId
      : current.activeDocumentSessionId;

  if (targetMode === 'DOCUMENT_MODE' && !resolvedDocId) {
    throw new Error('NO_ACTIVE_DOCUMENT_SESSION');
  }

  const reason: FeedTransitionReason =
    targetMode === 'INTEREST_MODE' ? 'MANUAL_SWITCH_TO_INTEREST' : 'MANUAL_SWITCH_TO_DOCUMENT';

  const result = applyExplicitModeTransition(current, targetMode, reason, {
    activeDocumentSessionId: resolvedDocId,
  });

  const saved = store.upsertFeedSession(result.nextState);
  persistTransitionIfChanged(
    userId,
    saved.id,
    result.fromMode,
    result.toMode,
    result.reason,
    result.metrics,
    null,
  );

  return {
    feedSession: saved,
    transitioned: result.transitioned,
  };
}

/**
 * Persists a structured behavioral interaction event and syncs user_video_feedback when applicable.
 */
export function ingestRecommendationEvent(userId: string, event: RecommendationEventInput) {
  const stored = store.recordVideoInteraction({
    userId,
    videoId: event.videoId ?? null,
    sessionId: event.sessionId ?? null,
    eventType: event.eventType,
    watchSeconds: event.watchSeconds ?? 0,
    metadata: event.metadata ?? {},
  });

  if (event.videoId) {
    const video = store.getVideoById(event.videoId);
    if (video) {
      if (
        event.eventType === 'VIDEO_IMPRESSION' ||
        event.eventType === 'VIDEO_STARTED' ||
        event.eventType === 'WATCH_DURATION' ||
        event.eventType === 'VIDEO_COMPLETED' ||
        event.eventType === 'VIDEO_SKIPPED'
      ) {
        store.markVideosSeen(userId, [
          {
            videoId: video.id,
            externalVideoId: video.externalVideoId,
            surface: event.metadata?.surface === 'home' ? 'home' : 'reels',
          },
        ]);
      }

      switch (event.eventType) {
        case 'VIDEO_LIKED':
          store.upsertFeedback({ userId, video, reaction: 'LIKE' });
          break;
        case 'NOT_INTERESTED':
          store.upsertFeedback({ userId, video, reaction: 'DISLIKE' });
          break;
        case 'VIDEO_COMPLETED':
          store.upsertFeedback({ userId, video, isCompleted: true, incrementWatch: true });
          break;
        case 'VIDEO_SKIPPED':
          store.upsertFeedback({ userId, video, incrementSkip: true });
          break;
        case 'VIDEO_STARTED':
          store.upsertFeedback({ userId, video, incrementWatch: true });
          break;
        default:
          break;
      }
    }
  }

  return stored;
}
