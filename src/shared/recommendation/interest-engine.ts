import type { CanonicalVideo, SearchQuerySpec, UserVideoFeedbackRecord } from '../contracts.ts';
import { type BehavioralProfile, computeBehavioralAdjustment } from './feedback-signals.ts';
import { rankWithContextualDiversity, resolveDiversityWeight } from './ranking.ts';
import {
  buildExplainableReasons,
  evaluateEducationalQuality,
  evaluateFreshnessScore,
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
// Works seamlessly even with 0 uploaded documents, driven by academic
// specialization, selected interests, preferred topics, and engagement history.
// ============================================================================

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
 */
export function buildInterestDiscoveryQueries(
  preferences: UserPreferenceProfile,
  page: number = 1,
  maxQueries: number = 3,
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
  ];
  const modifiersAr = [
    'شرح مبسط #shorts',
    'معلومة تعليمية سريعة #shorts',
    'شرح في دقيقة #shorts',
    'أساسيات ومفاهيم #shorts',
  ];
  const modifiers = primaryLang === 'ar' ? modifiersAr : modifiersEn;

  const queries: SearchQuerySpec[] = [];
  const startIdx = ((safePage - 1) * maxQueries) % topicSeeds.length;

  for (let i = 0; i < Math.min(maxQueries, topicSeeds.length); i++) {
    const seed = topicSeeds[(startIdx + i) % topicSeeds.length];
    const mod = modifiers[(safePage - 1 + i) % modifiers.length];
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

export interface ScoreInterestFeedInput {
  candidates: Array<{ video: CanonicalVideo; topicHint?: string }>;
  preferences: UserPreferenceProfile;
  feedbackHistory?: UserVideoFeedbackRecord[];
  interactions?: StoredVideoInteraction[];
  behavioralProfile?: BehavioralProfile | null;
  existingVideoIds?: Set<string>;
  weights?: InterestScoringWeights;
  nowMs?: number;
  limit?: number;
}

/**
 * Validates, scores (0-100), and diversifies interest-based educational candidates.
 */
export function scoreAndRankInterestCandidates(input: ScoreInterestFeedInput): ScoredCandidate[] {
  const weights = input.weights ?? DEFAULT_INTEREST_SCORING_WEIGHTS;
  const weightCheck = validateInterestScoringWeights(weights);
  if (!weightCheck.valid) {
    throw new Error(weightCheck.error);
  }

  const maxDuration = input.preferences.contentPreferences.maxDurationSeconds;
  const validated = validateCandidateBatch(input.candidates, {
    maxDurationSeconds: maxDuration,
    excludeWatched: input.preferences.recommendationSettings.excludeWatchedVideos,
    watchedVideoIds: input.behavioralProfile?.watchedVideoIds,
    notInterestedVideoIds: input.behavioralProfile?.notInterestedVideoIds,
    excludedTopics: input.preferences.excludedTopics,
    existingVideoIds: input.existingVideoIds,
  });

  const scored: ScoredCandidate[] = [];

  for (const entry of validated.valid) {
    const { video } = entry;
    const specScore = evaluateSpecializationScore(video, input.preferences.academicSpecialization);
    const interestEval = evaluateUserInterestMatch({
      video,
      preferences: input.preferences,
      feedbackHistory: input.feedbackHistory,
      interactions: input.interactions,
    });
    const eduQuality = evaluateEducationalQuality(video);
    const freshness = evaluateFreshnessScore(video.publishedAt, input.nowMs);

    let behavioralAffinity = 55;
    if (input.behavioralProfile) {
      const adj = computeBehavioralAdjustment(video, input.behavioralProfile);
      if (adj.excluded) continue;
      behavioralAffinity = clamp100(55 + adj.delta * 3.5);
    }

    const finalScore = clamp100(
      specScore * weights.specializationMatch +
        interestEval.score * weights.interestMatch +
        behavioralAffinity * weights.behavioralAffinity +
        eduQuality * weights.educationalQuality +
        freshness * weights.freshnessDiversity,
    );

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

    scored.push({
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

  return rankWithContextualDiversity(scored, {
    minRelevanceScore: 30, // Interest mode still filters truly low-quality/off-topic noise
    diversityPenaltyWeight: resolveDiversityWeight(
      input.preferences.recommendationSettings.diversityLevel,
    ),
    excludeWatched: input.preferences.recommendationSettings.excludeWatchedVideos,
    behavioralProfile: input.behavioralProfile,
    limit: input.limit,
  });
}
