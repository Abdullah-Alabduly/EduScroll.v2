import type { CanonicalVideo, SearchQuerySpec, UserVideoFeedbackRecord } from '../contracts.ts';
import { type BehavioralProfile, computeBehavioralAdjustment } from './feedback-signals.ts';
import { rankWithContextualDiversity, resolveDiversityWeight } from './ranking.ts';
import {
  buildExplainableReasons,
  evaluateEducationalQuality,
  evaluateFreshnessScore,
  evaluateRecencyPriorityScore,
  evaluateUserInterestMatch,
} from './scoring.ts';
import { getRelatedTopicLabels, resolveTopicNodeIds, tokenizeText } from './topic-hierarchy.ts';
import {
  DEFAULT_INTEREST_SCORING_WEIGHTS,
  type InterestScoringWeights,
  type ScoreBreakdown,
  type ScoredCandidate,
  type StoredVideoInteraction,
  type UserPreferenceProfile,
} from './types.ts';
import { validateCandidateBatch } from './validator.ts';

// ============================================================================
// Phase H / Section 11 — Independent Interest-Based Recommendation Engine
// Supports:
//  - Recency-prioritized scoring for fresh Interest Reels & Home feeds
//  - Cross-session seen video exclusion so returning users never repeat feeds
//  - Rare reappearance rule (<= 1 in 15–20 videos, strictly liked/saved/followed)
//  - Deterministic daily rotation via dailySeed (YYYY-MM-DD) for Home & Reels
// ============================================================================

export const RARE_REAPPEARANCE_INTERVAL = 18; // At most 1 in 18 videos (~5.5%, within 1 in 15–20)

const DEFAULT_FALLBACK_TOPICS_EN = [
  'Computer Science concepts',
  'Science explained',
  'Mathematics fundamentals',
];

const DEFAULT_FALLBACK_TOPICS_AR = [
  'علوم الحاسوب شرح مبسط',
  'العلوم شرح سريع',
  'الرياضيات مفاهيم أساسية',
];

/**
 * Deterministic 32-bit FNV-1a hash normalized into [0, 1).
 * Used for stable daily feed rotation and rare reappearance spacing.
 */
export function computeDeterministicHashUnit(seed: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) / 0x100000000;
}

export function validateInterestScoringWeights(weights: InterestScoringWeights): {
  valid: boolean;
  sum: number;
  error?: string;
} {
  const vals = [
    weights.specializationMatch,
    weights.interestMatch,
    weights.behavioralAffinity,
    weights.educationalQuality,
    weights.freshnessDiversity,
  ];
  for (const v of vals) {
    if (!Number.isFinite(v) || v < 0) {
      return { valid: false, sum: NaN, error: 'Interest weights must be finite non-negative numbers.' };
    }
  }
  const sum = vals.reduce((acc, v) => acc + v, 0);
  if (Math.abs(sum - 1.0) > 1e-6) {
    return { valid: false, sum: Number(sum.toFixed(6)), error: `Interest weights must sum to 1.0 (got ${sum.toFixed(4)}).` };
  }
  return { valid: true, sum: Number(sum.toFixed(6)) };
}

/**
 * Generates multi-angle short-video search queries strictly from the user's
 * specialization, selected interests, and preferred learning topics (independent of any document).
 * When `dailySeed` is provided, deterministically rotates topic order & query modifiers every day.
 */
export function buildInterestDiscoveryQueries(
  preferences: UserPreferenceProfile,
  page: number = 1,
  maxQueries: number = 3,
  options?: { dailySeed?: string },
): SearchQuerySpec[] {
  const primaryLang: 'en' | 'ar' =
    preferences.contentPreferences.preferredLanguages[0] === 'ar' ? 'ar' : 'en';
  const safePage = Math.max(1, Math.floor(page));
  const excludedLower = new Set(preferences.excludedTopics.map((t) => t.trim().toLowerCase()));

  const topicSeeds: string[] = [];
  const pushSeed = (raw: string) => {
    const cleaned = raw.trim();
    if (!cleaned || excludedLower.has(cleaned.toLowerCase())) return;
    if (!topicSeeds.some((s) => s.toLowerCase() === cleaned.toLowerCase())) {
      topicSeeds.push(cleaned);
    }
  };

  for (const interest of preferences.selectedInterests) pushSeed(interest);
  for (const preferred of preferences.preferredLearningTopics) pushSeed(preferred);
  if (preferences.academicSpecialization.trim()) {
    pushSeed(preferences.academicSpecialization);
    for (const child of getRelatedTopicLabels(preferences.academicSpecialization, 3)) {
      pushSeed(child);
    }
  }

  if (topicSeeds.length === 0) {
    const defaults = primaryLang === 'ar' ? DEFAULT_FALLBACK_TOPICS_AR : DEFAULT_FALLBACK_TOPICS_EN;
    for (const d of defaults) pushSeed(d);
  }

  const modifiersEn = [
    'explained in 1 minute #shorts',
    'short educational video #shorts',
    'quick concept tutorial #shorts',
    'fundamentals explained #shorts',
    'visual explanation #shorts',
    'practical example #shorts',
    'key insight explained #shorts',
    'beginner guide #shorts',
    'core concept breakdown #shorts',
    'how it works #shorts',
  ];
  const modifiersAr = [
    'شرح مبسط #shorts',
    'معلومة تعليمية سريعة #shorts',
    'شرح في دقيقة #shorts',
    'أساسيات ومفاهيم #shorts',
    'مثال عملي سريع #shorts',
    'كيف يعمل #shorts',
    'فكرة أساسية #shorts',
    'ملخص تعليمي #shorts',
    'للمبتدئين #shorts',
    'شرح بصري سريع #shorts',
  ];
  const modifiers = primaryLang === 'ar' ? modifiersAr : modifiersEn;

  const dailyTopicShift = options?.dailySeed
    ? Math.floor(computeDeterministicHashUnit(`${options.dailySeed}:topics`) * topicSeeds.length)
    : 0;
  const dailyModShift = options?.dailySeed
    ? Math.floor(computeDeterministicHashUnit(`${options.dailySeed}:mods`) * modifiers.length)
    : 0;

  const queries: SearchQuerySpec[] = [];
  const seedStride = Math.min(maxQueries, topicSeeds.length);
  const startIdx = ((safePage - 1) * seedStride + dailyTopicShift) % topicSeeds.length;
  const modOffset = ((safePage - 1) * 3 + dailyModShift) % modifiers.length;

  for (let i = 0; i < seedStride; i++) {
    const seed = topicSeeds[(startIdx + i) % topicSeeds.length];
    const mod = modifiers[(modOffset + i) % modifiers.length];
    queries.push({
      query: `${seed} ${mod}`.replace(/\s+/g, ' ').trim(),
      language: primaryLang,
      conceptTarget: seed,
    });
  }

  return queries;
}

function clamp100(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Number(Math.max(0, Math.min(100, v)).toFixed(2));
}

function evaluateSpecializationScore(video: CanonicalVideo, specialization: string): number {
  const spec = specialization.trim().toLowerCase();
  if (!spec) return 50; // Neutral baseline when specialization is unset
  const text = `${video.title} ${video.description}`.toLowerCase();
  if (text.includes(spec)) return 98;

  const specNodes = new Set(resolveTopicNodeIds(spec));
  const videoNodes = resolveTopicNodeIds(text);
  if (videoNodes.some((n) => specNodes.has(n))) return 85;

  const specTokens = tokenizeText(spec);
  const videoTokens = new Set(tokenizeText(text));
  if (specTokens.length > 0) {
    const ratio = specTokens.filter((t) => videoTokens.has(t)).length / specTokens.length;
    if (ratio > 0) return clamp100(45 + ratio * 45);
  }
  return 25;
}

function matchesIdSet(video: CanonicalVideo, idSet?: ReadonlySet<string>): boolean {
  if (!idSet || idSet.size === 0) return false;
  return idSet.has(video.externalVideoId) || idSet.has(video.id);
}

/**
 * Returns true if a previously seen video is eligible for rare reappearance:
 * it must be liked, saved, or from a followed creator — and NOT already loaded
 * in the active session or marked Not Interested.
 */
export function isRareReappearanceEligible(
  video: CanonicalVideo,
  context: {
    seenVideoIds?: ReadonlySet<string>;
    existingVideoIds?: ReadonlySet<string>;
    notInterestedVideoIds?: ReadonlySet<string>;
    likedVideoIds?: ReadonlySet<string>;
    savedVideoIds?: ReadonlySet<string>;
    followedChannelsNormalized?: ReadonlySet<string>;
  },
): boolean {
  if (!matchesIdSet(video, context.seenVideoIds)) return false;
  if (matchesIdSet(video, context.existingVideoIds)) return false;
  if (matchesIdSet(video, context.notInterestedVideoIds)) return false;

  if (matchesIdSet(video, context.likedVideoIds)) return true;
  if (matchesIdSet(video, context.savedVideoIds)) return true;
  const channelNorm = video.channelTitle.trim().toLowerCase();
  if (channelNorm && context.followedChannelsNormalized?.has(channelNorm)) return true;
  return false;
}

/**
 * Determines whether a single rare-reappearance slot is permitted within the current batch.
 * Mathematically bounds reappearances to at most 1 in `interval` (default 18, within 1 in 15–20)
 * videos, never allows more than 1 per batch, and never places a repeat at index 0 of page 1.
 */
export function resolveRareReappearanceSlot(input: {
  seed: string;
  batchSize: number;
  page: number;
  seenHistoryOffset: number;
  interval?: number;
}): number | null {
  const safeBatch = Math.max(0, Math.floor(input.batchSize));
  if (safeBatch === 0) return null;
  const interval = Math.max(15, Math.min(20, Math.floor(input.interval ?? RARE_REAPPEARANCE_INTERVAL)));
  const offset = Math.max(0, Math.floor(input.seenHistoryOffset));
  const targetMod = Math.floor(computeDeterministicHashUnit(`${input.seed}:rare-mod`) * interval);

  for (let slot = 0; slot < safeBatch; slot++) {
    // Fresh session entry (page 1, slot 0) must always be a brand-new unseen video
    if (input.page <= 1 && slot === 0) continue;
    const globalPos = offset + slot;
    if (globalPos > 0 && globalPos % interval === targetMod) {
      return slot;
    }
  }
  return null;
}

export interface ScoreInterestFeedInput {
  candidates: Array<{ video: CanonicalVideo; topicHint?: string }>;
  preferences: UserPreferenceProfile;
  feedbackHistory?: UserVideoFeedbackRecord[];
  interactions?: StoredVideoInteraction[];
  behavioralProfile?: BehavioralProfile | null;
  /** Videos already present in the current in-memory session feed (strictly excluded). */
  existingVideoIds?: Set<string>;
  /** Cross-session seen video IDs (excluded on re-entry except via rare reappearance rule). */
  seenVideoIds?: Set<string>;
  /** Liked video IDs eligible for rare reappearance. */
  likedVideoIds?: Set<string>;
  /** Saved video IDs eligible for rare reappearance. */
  savedVideoIds?: Set<string>;
  /** Followed creator channel titles eligible for rare reappearance. */
  followedChannels?: string[];
  /** Daily date seed (e.g. `YYYY-MM-DD:userId`) for daily Home & Reels rotation. */
  dailySeed?: string;
  surface?: 'reels' | 'home';
  page?: number;
  /** Running count of seen/delivered videos for exact rare-reappearance spacing. */
  seenHistoryOffset?: number;
  /** Prioritize recent uploads strongly (defaults to true for Interest Mode). */
  preferRecent?: boolean;
  rareReappearanceInterval?: number;
  weights?: InterestScoringWeights;
  nowMs?: number;
  limit?: number;
}

/**
 * Validates, filters cross-session seen history (with rare liked/saved/followed reappearance),
 * applies recency-prioritized 0-100 scoring + daily rotation, and diversifies candidates.
 */
export function scoreAndRankInterestCandidates(input: ScoreInterestFeedInput): ScoredCandidate[] {
  const weights = input.weights ?? DEFAULT_INTEREST_SCORING_WEIGHTS;
  const weightCheck = validateInterestScoringWeights(weights);
  if (!weightCheck.valid) {
    throw new Error(weightCheck.error);
  }

  const maxDuration = input.preferences.contentPreferences.maxDurationSeconds;
  const preferRecent = input.preferRecent !== false;
  const page = Math.max(1, Math.floor(input.page ?? 1));
  const followedChannelsNormalized = new Set(
    (input.followedChannels ?? []).map((ch) => ch.trim().toLowerCase()).filter(Boolean),
  );

  // Build combined seen set from explicit cross-session history + watched videos when excludeWatched is set
  const effectiveSeenIds = new Set<string>(input.seenVideoIds ?? []);
  if (input.preferences.recommendationSettings.excludeWatchedVideos && input.behavioralProfile) {
    for (const id of input.behavioralProfile.watchedVideoIds) {
      effectiveSeenIds.add(id);
    }
  }

  // First validate structural gates (duration, embeddable, not-interested, excluded topics, current-session dedup)
  // without dropping rare-reappearance-eligible seen videos yet.
  const validated = validateCandidateBatch(input.candidates, {
    maxDurationSeconds: maxDuration,
    excludeWatched: false,
    watchedVideoIds: undefined,
    notInterestedVideoIds: input.behavioralProfile?.notInterestedVideoIds,
    excludedTopics: input.preferences.excludedTopics,
    existingVideoIds: input.existingVideoIds,
  });

  const unseenEntries: Array<{ video: CanonicalVideo; topicHint?: string }> = [];
  const rareEntries: Array<{ video: CanonicalVideo; topicHint?: string }> = [];

  for (const entry of validated.valid) {
    if (matchesIdSet(entry.video, effectiveSeenIds)) {
      if (
        isRareReappearanceEligible(entry.video, {
          seenVideoIds: effectiveSeenIds,
          existingVideoIds: input.existingVideoIds,
          notInterestedVideoIds: input.behavioralProfile?.notInterestedVideoIds,
          likedVideoIds: input.likedVideoIds,
          savedVideoIds: input.savedVideoIds,
          followedChannelsNormalized,
        })
      ) {
        rareEntries.push(entry);
      }
      // Ordinary seen videos (not liked/saved/followed) are excluded from fresh feeds
      continue;
    }
    unseenEntries.push(entry);
  }

  const scoreEntries = (
    entries: Array<{ video: CanonicalVideo; topicHint?: string }>,
  ): ScoredCandidate[] => {
    const scoredList: ScoredCandidate[] = [];
    for (const entry of entries) {
      const { video } = entry;
      const specScore = evaluateSpecializationScore(video, input.preferences.academicSpecialization);
      const interestEval = evaluateUserInterestMatch({
        video,
        preferences: input.preferences,
        feedbackHistory: input.feedbackHistory,
        interactions: input.interactions,
      });
      const eduQuality = evaluateEducationalQuality(video);
      const freshness = preferRecent
        ? evaluateRecencyPriorityScore(video.publishedAt, input.nowMs)
        : evaluateFreshnessScore(video.publishedAt, input.nowMs);

      let behavioralAffinity = 55;
      if (input.behavioralProfile) {
        const adj = computeBehavioralAdjustment(video, input.behavioralProfile);
        if (adj.excluded) continue;
        behavioralAffinity = clamp100(55 + adj.delta * 3.5);
      }

      // Small creator-follow boost when user explicitly follows this channel
      const isFollowedChannel = followedChannelsNormalized.has(
        video.channelTitle.trim().toLowerCase(),
      );
      if (isFollowedChannel) {
        behavioralAffinity = clamp100(behavioralAffinity + 10);
      }

      const baseScore =
        specScore * weights.specializationMatch +
        interestEval.score * weights.interestMatch +
        behavioralAffinity * weights.behavioralAffinity +
        eduQuality * weights.educationalQuality +
        freshness * weights.freshnessDiversity;

      // Deterministic daily rotation jitter (±6.5 points) so daily Home & Reels feeds rotate
      // freshly each day while keeping relevant & recent videos firmly on top
      const dailyDelta = input.dailySeed
        ? (computeDeterministicHashUnit(`${input.dailySeed}:${video.externalVideoId}`) - 0.5) * 13
        : 0;
      const finalScore = clamp100(baseScore + dailyDelta);

      const matchedTopic =
        interestEval.matchedInterest ||
        entry.topicHint ||
        input.preferences.selectedInterests[0] ||
        input.preferences.academicSpecialization ||
        'Learning';

      const breakdown: ScoreBreakdown = {
        semanticSimilarity: specScore,
        topicMatch: interestEval.score,
        conceptMatch: interestEval.score,
        userInterestMatch: interestEval.score,
        educationalQuality: eduQuality,
        freshnessDiversity: freshness,
      };

      const { reasons, reasonsAr } = buildExplainableReasons({
        breakdown,
        matchType: 'INTEREST',
        matchedTopic,
        matchedConcept: matchedTopic,
        matchedInterest: interestEval.matchedInterest || entry.topicHint || null,
        sourceMode: 'INTEREST_MODE',
      });

      scoredList.push({
        video,
        score: finalScore,
        finalRankingScore: finalScore,
        diversityPenalty: 0,
        breakdown,
        matchedTopic,
        matchedConcept: matchedTopic,
        matchType: 'INTEREST',
        semanticSource: 'metadata_fallback',
        confidence: 0.78,
        reasons,
        reasonsAr,
        sourceMode: 'INTEREST_MODE',
        isFallbackLanguage: !(
          input.preferences.contentPreferences.preferredLanguages as readonly string[]
        ).includes(video.language),
      });
    }
    return scoredList;
  };

  const scoredUnseen = scoreEntries(unseenEntries);
  const rankedUnseen = rankWithContextualDiversity(scoredUnseen, {
    minRelevanceScore: 30,
    diversityPenaltyWeight: resolveDiversityWeight(
      input.preferences.recommendationSettings.diversityLevel,
    ),
    excludeWatched: false,
    behavioralProfile: input.behavioralProfile,
    limit: input.limit,
  });

  // Apply the rare reappearance rule (at most 1 in 15–20 videos, strictly liked/saved/followed)
  if (rareEntries.length > 0) {
    const batchSize = input.limit ?? Math.max(1, rankedUnseen.length);
    const seed = `${input.dailySeed ?? 'default'}:${input.preferences.userId}:${input.surface ?? 'reels'}`;
    const rareSlot = resolveRareReappearanceSlot({
      seed,
      batchSize,
      page,
      seenHistoryOffset: input.seenHistoryOffset ?? effectiveSeenIds.size,
      interval: input.rareReappearanceInterval,
    });

    if (rareSlot !== null) {
      const scoredRare = scoreEntries(rareEntries).sort(
        (a, b) => b.finalRankingScore - a.finalRankingScore,
      );
      const chosenRare = scoredRare[0];
      if (chosenRare) {
        const result = [...rankedUnseen];
        const insertAt = Math.min(rareSlot, result.length);
        result.splice(insertAt, 0, chosenRare);
        return typeof input.limit === 'number' ? result.slice(0, input.limit) : result;
      }
    }
  }

  return rankedUnseen;
}
