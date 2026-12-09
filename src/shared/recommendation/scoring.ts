import type { CanonicalVideo, UserVideoFeedbackRecord } from '../contracts.ts';
import { resolveVideoIsVertical } from '../video-orientation.ts';
import {
  evaluateHierarchicalTopicMatch,
  resolveTopicNodeIds,
  tokenizeText,
} from './topic-hierarchy.ts';
import {
  DEFAULT_DOCUMENT_SCORING_WEIGHTS,
  type DocumentProfile,
  type DocumentScoringWeights,
  type ScoreBreakdown,
  type ScoredCandidate,
  type StoredVideoInteraction,
  type UserPreferenceProfile,
} from './types.ts';

// ============================================================================
// Phase F / Sections 7 & 8 — Modular 0-100 Scoring Engine & Explainability
//
// Formula (Document Mode):
//   FinalScore = SemanticSimilarity * 0.35
//              + TopicMatch * 0.25
//              + ConceptMatch * 0.15
//              + UserInterestMatch * 0.10
//              + EducationalQuality * 0.10
//              + FreshnessDiversity * 0.05
// ============================================================================

const WEIGHT_SUM_TOLERANCE = 1e-6;
/** Priority boost applied in Document Mode to vertical Shorts (capped at 100) while keeping horizontal videos allowed. */
export const VERTICAL_SHORTS_PRIORITY_BONUS = 12;

export function validateDocumentScoringWeights(weights: DocumentScoringWeights): {
  valid: boolean;
  sum: number;
  error?: string;
} {
  const values = [
    weights.semanticSimilarity,
    weights.topicMatch,
    weights.conceptMatch,
    weights.userInterestMatch,
    weights.educationalQuality,
    weights.freshnessDiversity,
  ];

  for (const v of values) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
      return { valid: false, sum: NaN, error: 'All scoring weights must be finite non-negative numbers.' };
    }
  }

  const sum = values.reduce((acc, v) => acc + v, 0);
  if (Math.abs(sum - 1.0) > WEIGHT_SUM_TOLERANCE) {
    return {
      valid: false,
      sum: Number(sum.toFixed(6)),
      error: `Scoring weights must sum to 1.0 (received ${sum.toFixed(4)}).`,
    };
  }

  return { valid: true, sum: Number(sum.toFixed(6)) };
}

/**
 * Exact cosine similarity between two embedding vectors, normalized to [0, 100].
 * Returns null if embeddings are missing, empty, or dimension-mismatched.
 */
export function computeEmbeddingCosineScore(
  vecA: number[] | null | undefined,
  vecB: number[] | null | undefined,
): number | null {
  if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length === 0 || vecA.length !== vecB.length) {
    return null;
  }

  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < vecA.length; i++) {
    const a = vecA[i];
    const b = vecB[i];
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    dot += a * b;
    magA += a * a;
    magB += b * b;
  }

  if (magA === 0 || magB === 0) return null;
  const cosine = dot / (Math.sqrt(magA) * Math.sqrt(magB));
  // Embedding cosine similarity for topical text typically spans [0.2, 0.95];
  // map [-1, 1] safely into [0, 100] with realistic calibration for [0, 1] positive space.
  const clamped = Math.max(0, Math.min(1, cosine));
  return Number((clamped * 100).toFixed(2));
}

function clamp100(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Number(Math.max(0, Math.min(100, value)).toFixed(2));
}

/**
 * Computes metadata-based semantic similarity when an embedding vector is unavailable.
 * Transparently returns lower confidence when descriptions are short/missing.
 */
function computeMetadataSemanticFallback(
  video: CanonicalVideo,
  profile: DocumentProfile,
  llmRelevanceScore?: number,
): { score: number; confidence: number } {
  const hasRichDescription = video.description.trim().length >= 45;
  const baseConfidence = hasRichDescription ? 0.68 : 0.45;

  const videoTokens = new Set(tokenizeText(`${video.title} ${video.description}`));
  const docTokens = Array.from(
    new Set([
      ...tokenizeText(profile.primaryTopic),
      ...profile.topics.flatMap(tokenizeText),
      ...profile.concepts.flatMap(tokenizeText),
      ...profile.keywords.flatMap(tokenizeText),
    ]),
  );

  if (docTokens.length === 0 || videoTokens.size === 0) {
    return { score: 0, confidence: 0.25 };
  }

  let hits = 0;
  for (const token of docTokens) {
    if (videoTokens.has(token)) hits += 1;
  }

  // Emphasize title alignment + weighted coverage against key document vocabulary
  const titleTokens = new Set(tokenizeText(video.title));
  const coreDocTokens = Array.from(
    new Set([
      ...tokenizeText(profile.primaryTopic),
      ...profile.concepts.slice(0, 6).flatMap(tokenizeText),
    ]),
  );
  const titleHits = coreDocTokens.filter((t) => titleTokens.has(t)).length;
  const titleRatio = coreDocTokens.length > 0 ? Math.min(1, titleHits / Math.min(3, coreDocTokens.length)) : 0;
  const vocabRatio = Math.min(1, hits / Math.min(7, docTokens.length));

  const lexicalScore = clamp100((vocabRatio * 0.6 + titleRatio * 0.4) * 95);

  if (typeof llmRelevanceScore === 'number' && Number.isFinite(llmRelevanceScore)) {
    const llm100 = clamp100(llmRelevanceScore * 100);
    // Blend calibrated LLM relevance with lexical grounding
    return {
      score: clamp100(llm100 * 0.7 + lexicalScore * 0.3),
      confidence: Math.min(0.85, baseConfidence + 0.15),
    };
  }

  // Slightly damp confidence when metadata is thin so missing descriptions cannot inflate semantic scores
  const metadataPenalty = hasRichDescription ? 1.0 : 0.88;
  return {
    score: clamp100(lexicalScore * metadataPenalty),
    confidence: baseConfidence,
  };
}

/**
 * Evaluates how directly the candidate explains extracted document concepts (0..100).
 */
export function evaluateConceptMatch(
  video: CanonicalVideo,
  profile: DocumentProfile,
): { score: number; matchedConcept: string; matchedCount: number } {
  const videoText = `${video.title} ${video.description}`.toLowerCase();
  const videoTokens = new Set(tokenizeText(videoText));
  const titleTokens = new Set(tokenizeText(video.title));

  const concepts = profile.concepts.filter((c) => c.trim().length >= 2);
  if (concepts.length === 0) {
    return { score: 0, matchedConcept: profile.primaryTopic, matchedCount: 0 };
  }

  let bestConcept = concepts[0];
  let bestStrength = 0;
  let matchedCount = 0;

  for (const concept of concepts) {
    const lower = concept.toLowerCase();
    const cTokens = tokenizeText(lower);
    if (cTokens.length === 0) continue;

    let strength = 0;
    if (videoText.includes(lower)) {
      strength = video.title.toLowerCase().includes(lower) ? 1.0 : 0.9;
    } else {
      const textHits = cTokens.filter((t) => videoTokens.has(t)).length / cTokens.length;
      const titleHits = cTokens.filter((t) => titleTokens.has(t)).length / cTokens.length;
      strength = Math.max(textHits * 0.85, titleHits * 0.95);
    }

    if (strength >= 0.5) {
      matchedCount += 1;
    }
    if (strength > bestStrength) {
      bestStrength = strength;
      bestConcept = concept;
    }
  }

  // Reward strong direct explanation of a concept + multi-concept coverage
  const multiBonus = Math.min(20, Math.max(0, matchedCount - 1) * 10);
  const rawScore = bestStrength * 80 + multiBonus;

  return {
    score: clamp100(rawScore),
    matchedConcept: bestConcept,
    matchedCount,
  };
}

/**
 * Evaluates alignment with the user's academic specialization, interests, and positive history (0..100).
 */
export function evaluateUserInterestMatch(input: {
  video: CanonicalVideo;
  preferences?: UserPreferenceProfile | null;
  feedbackHistory?: UserVideoFeedbackRecord[];
  interactions?: StoredVideoInteraction[];
}): { score: number; matchedInterest: string | null } {
  const { video, preferences, feedbackHistory = [], interactions = [] } = input;
  const candidateText = `${video.title} ${video.description}`.toLowerCase();
  const candidateTokens = new Set(tokenizeText(candidateText));
  const videoNodes = new Set(resolveTopicNodeIds(candidateText));

  let score = 35; // neutral baseline when user hasn't configured preferences yet
  let matchedInterest: string | null = null;

  if (preferences) {
    const terms: Array<{ label: string; weight: number }> = [];
    if (preferences.academicSpecialization.trim()) {
      terms.push({ label: preferences.academicSpecialization.trim(), weight: 32 });
    }
    for (const interest of preferences.selectedInterests) {
      terms.push({ label: interest.trim(), weight: 28 });
    }
    for (const topic of preferences.preferredLearningTopics) {
      terms.push({ label: topic.trim(), weight: 24 });
    }

    if (terms.length > 0) {
      let bestTermBoost = 0;
      for (const term of terms) {
        const lower = term.label.toLowerCase();
        if (!lower) continue;
        if (candidateText.includes(lower)) {
          if (term.weight + 25 > bestTermBoost) {
            bestTermBoost = term.weight + 25;
            matchedInterest = term.label;
          }
          continue;
        }
        const termTokens = tokenizeText(lower);
        const ratio =
          termTokens.length > 0
            ? termTokens.filter((t) => candidateTokens.has(t)).length / termTokens.length
            : 0;
        if (ratio >= 0.5) {
          const boost = Math.round((term.weight + 15) * ratio);
          if (boost > bestTermBoost) {
            bestTermBoost = boost;
            matchedInterest = term.label;
          }
          continue;
        }
        // Taxonomy overlap with interest/specialization
        const termNodes = resolveTopicNodeIds(lower);
        if (termNodes.some((n) => videoNodes.has(n))) {
          const boost = Math.round(term.weight * 0.9);
          if (boost > bestTermBoost) {
            bestTermBoost = boost;
            matchedInterest = term.label;
          }
        }
      }
      score = 25 + bestTermBoost;
    }

    // Language preference boost
    if ((preferences.contentPreferences.preferredLanguages as readonly string[]).includes(video.language)) {
      score += 8;
    }
  }

  // Positive behavioral affinity from same channel or past likes/completions/saves
  const sameChannelPositive = feedbackHistory.filter(
    (fb) => fb.channelId === video.channelId && (fb.reaction === 'LIKE' || fb.isCompleted),
  ).length;
  if (sameChannelPositive > 0) {
    score += Math.min(18, sameChannelPositive * 6);
  }

  const savedBoost = interactions.some(
    (ev) => ev.videoId === video.id && ev.eventType === 'VIDEO_SAVED',
  );
  if (savedBoost) score += 10;

  return { score: clamp100(score), matchedInterest };
}

const TRUSTED_EDU_CHANNEL_HINTS = [
  'khan',
  'mit',
  'stanford',
  'crashcourse',
  '3blue1brown',
  'ted-ed',
  'amoeba',
  'bioman',
  'fireship',
  'computerphile',
  'numberphile',
  'academy',
  'university',
  'college',
  'professor',
  'science',
  'biology',
  'math',
  'physics',
  'أكاديمية',
  'جامعة',
  'دروس',
  'تعليم',
];

const EDU_SIGNAL_TERMS = [
  'explained',
  'tutorial',
  'lesson',
  'lecture',
  'course',
  'introduction',
  'fundamentals',
  'overview',
  'guide',
  'visualized',
  'how',
  'why',
  'concept',
  'definition',
  'example',
  'شرح',
  'درس',
  'مفهوم',
  'تعلم',
  'مقدمة',
  'تبسيط',
  'ملخص',
  'محاضرة',
];

const CLICKBAIT_PENALTY_TERMS = [
  'prank',
  'reaction',
  'drama',
  'roast',
  'gossip',
  'giveaway',
  'meme',
  'vlog',
  'unboxing',
  'مقلب',
  'تحدي مضحك',
];

/**
 * Evaluates trustworthy educational quality signals (0..100) without equating popularity with quality.
 */
export function evaluateEducationalQuality(
  video: CanonicalVideo,
  llmEducationalSignal?: number,
): number {
  const titleLower = video.title.toLowerCase();
  const descLower = video.description.toLowerCase();
  const channelLower = video.channelTitle.toLowerCase();
  const combined = `${titleLower} ${descLower}`;

  let score = 45;

  // 1. Source / channel educational reliability hint
  if (TRUSTED_EDU_CHANNEL_HINTS.some((hint) => channelLower.includes(hint))) {
    score += 18;
  }

  // 2. Educational classification terms
  const eduHits = EDU_SIGNAL_TERMS.filter((term) => combined.includes(term)).length;
  score += Math.min(22, eduHits * 7);

  // 3. Description & metadata completeness
  const descLen = video.description.trim().length;
  if (descLen >= 100) score += 12;
  else if (descLen >= 40) score += 7;
  else if (descLen < 12) score -= 12;

  if (video.title.trim().length >= 15 && video.title.trim().length <= 100) {
    score += 5;
  }

  // 4. Short-form educational pacing (30s..120s is ideal micro-learning completeness)
  if (video.durationSeconds >= 30 && video.durationSeconds <= 120) {
    score += 6;
  } else if (video.durationSeconds < 20) {
    score -= 10;
  }

  // 5. Clickbait / non-educational penalty
  if (CLICKBAIT_PENALTY_TERMS.some((term) => combined.includes(term))) {
    score -= 30;
  }

  // Blend LLM educational signal if provided
  if (typeof llmEducationalSignal === 'number' && Number.isFinite(llmEducationalSignal)) {
    const llm100 = clamp100(llmEducationalSignal * 100);
    score = score * 0.55 + llm100 * 0.45;
  }

  return clamp100(score);
}

/**
 * Evaluates gentle freshness without penalizing timeless evergreen STEM lessons (0..100).
 */
export function evaluateFreshnessScore(publishedAt: string, nowMs: number = Date.now()): number {
  const ts = Date.parse(publishedAt);
  if (!Number.isFinite(ts)) return 65;
  const ageYears = Math.max(0, (nowMs - ts) / (365.25 * 86_400_000));
  // Evergreen floor at 55 so a great 6-year-old STEM explainer still scores solidly
  return clamp100(100 - Math.min(45, ageYears * 6.5));
}

/**
 * Strongly prioritizes recently published videos for Interest Reels and Daily Home feeds (0..100).
 * Keeps feeds current by rewarding uploads from the last weeks/months over multi-year-old clips.
 */
export function evaluateRecencyPriorityScore(
  publishedAt: string,
  nowMs: number = Date.now(),
): number {
  const ts = Date.parse(publishedAt);
  if (!Number.isFinite(ts)) return 40;
  const ageDays = Math.max(0, (nowMs - ts) / 86_400_000);
  if (ageDays <= 14) return 100;
  if (ageDays <= 30) return 96;
  if (ageDays <= 90) return 90;
  if (ageDays <= 180) return 82;
  if (ageDays <= 365) return 72;
  const ageYears = ageDays / 365.25;
  if (ageYears <= 2) return clamp100(72 - (ageYears - 1) * 18);
  if (ageYears <= 3) return clamp100(54 - (ageYears - 2) * 16);
  return clamp100(Math.max(12, 38 - (ageYears - 3) * 8));
}

/**
 * Generates grounded, non-fabricated bilingual recommendation reasons strictly from actual scoring signals.
 */
export function buildExplainableReasons(input: {
  breakdown: ScoreBreakdown;
  matchType: ScoredCandidate['matchType'];
  matchedTopic: string;
  matchedConcept: string;
  matchedInterest: string | null;
  sourceMode: 'DOCUMENT_MODE' | 'INTEREST_MODE';
}): { reasons: string[]; reasonsAr: string[] } {
  const reasons: string[] = [];
  const reasonsAr: string[] = [];

  if (input.sourceMode === 'DOCUMENT_MODE') {
    if (input.matchType === 'DIRECT_TOPIC' && input.breakdown.topicMatch >= 80) {
      reasons.push("Matches the document's primary topic");
      reasonsAr.push('يطابق الموضوع الرئيسي في ملفك الدراسي');
    } else if (input.matchType === 'SUBTOPIC' && input.breakdown.topicMatch >= 70) {
      reasons.push(`Covers a related subtopic: ${input.matchedTopic}`);
      reasonsAr.push(`يغطي موضوعاً فرعياً مرتبطاً: ${input.matchedTopic}`);
    } else if (input.matchType === 'RELATED_TOPIC' && input.breakdown.topicMatch >= 55) {
      reasons.push(`Connects to a related topic in ${input.matchedTopic}`);
      reasonsAr.push(`يرتبط بموضوع ذي صلة ضمن ${input.matchedTopic}`);
    }

    if (input.breakdown.conceptMatch >= 60) {
      reasons.push(`Explains a concept extracted from the document (${input.matchedConcept})`);
      reasonsAr.push(`يشرح مفهوماً مستخرجاً من ملفك (${input.matchedConcept})`);
    }

    if (input.breakdown.semanticSimilarity >= 72 && reasons.length < 3) {
      reasons.push('Strong semantic alignment with your study material');
      reasonsAr.push('توافق دلالي قوي مع محتوى المادة الدراسية');
    }

    if (input.matchedInterest && input.breakdown.userInterestMatch >= 65) {
      reasons.push(`Matches your selected interest in ${input.matchedInterest}`);
      reasonsAr.push(`يتوافق مع اهتمامك المختار في ${input.matchedInterest}`);
    }

    if (reasons.length === 0) {
      reasons.push(`Educational clip related to ${input.matchedConcept || input.matchedTopic}`);
      reasonsAr.push(`مقطع تعليمي مرتبط بـ ${input.matchedConcept || input.matchedTopic}`);
    }
  } else {
    if (input.matchedInterest) {
      reasons.push(`Matches your interest in ${input.matchedInterest}`);
      reasonsAr.push(`يتوافق مع اهتمامك في ${input.matchedInterest}`);
    }
    if (input.breakdown.educationalQuality >= 70) {
      reasons.push('High-clarity short educational explanation');
      reasonsAr.push('شرح تعليمي قصير وواضح');
    }
    if (reasons.length === 0) {
      reasons.push('Recommended based on your learning profile');
      reasonsAr.push('مقترح بناءً على ملف اهتماماتك التعليمية');
    }
  }

  return {
    reasons: reasons.slice(0, 3),
    reasonsAr: reasonsAr.slice(0, 3),
  };
}

export interface ScoreDocumentCandidateInput {
  video: CanonicalVideo;
  profile: DocumentProfile;
  videoEmbedding?: number[] | null;
  preferences?: UserPreferenceProfile | null;
  feedbackHistory?: UserVideoFeedbackRecord[];
  interactions?: StoredVideoInteraction[];
  llmRelevanceScore?: number;
  llmEducationalSignal?: number;
  isFallbackLanguage?: boolean;
  weights?: DocumentScoringWeights;
  nowMs?: number;
}

/**
 * Scores a single validated candidate video in Document Mode on a strict 0-100 scale.
 */
export function scoreDocumentCandidate(input: ScoreDocumentCandidateInput): ScoredCandidate {
  const weights = input.weights ?? DEFAULT_DOCUMENT_SCORING_WEIGHTS;
  const validation = validateDocumentScoringWeights(weights);
  if (!validation.valid) {
    throw new Error(validation.error);
  }

  const candidateText = `${input.video.title} ${input.video.description}`;

  // 1. Semantic Similarity (35%) — Real embedding cosine when available, transparent metadata fallback otherwise
  const cosineScore = computeEmbeddingCosineScore(input.profile.embedding, input.videoEmbedding);
  let semanticSimilarity: number;
  let semanticSource: 'embedding' | 'metadata_fallback';
  let confidence: number;

  if (cosineScore !== null) {
    semanticSimilarity = cosineScore;
    semanticSource = 'embedding';
    confidence = Math.min(1, Math.max(0.75, input.profile.confidence));
  } else {
    const fallback = computeMetadataSemanticFallback(
      input.video,
      input.profile,
      input.llmRelevanceScore,
    );
    semanticSimilarity = fallback.score;
    semanticSource = 'metadata_fallback';
    confidence = Number((fallback.confidence * input.profile.confidence).toFixed(3));
  }

  // 2. Topic Match (25%) — Hierarchical topic matching
  const topicEval = evaluateHierarchicalTopicMatch({
    primaryTopic: input.profile.primaryTopic,
    subtopics: [...input.profile.subtopics, ...input.profile.topics],
    candidateText,
  });

  // 3. Concept Match (15%)
  const conceptEval = evaluateConceptMatch(input.video, input.profile);

  // 4. User Interest Match (10%) — Secondary to document relevance in Document Mode
  const interestEval = evaluateUserInterestMatch({
    video: input.video,
    preferences: input.preferences,
    feedbackHistory: input.feedbackHistory,
    interactions: input.interactions,
  });

  // 5. Educational Quality (10%)
  const educationalQuality = evaluateEducationalQuality(input.video, input.llmEducationalSignal);

  // 6. Freshness & Diversity baseline (5%)
  const freshnessDiversity = evaluateFreshnessScore(input.video.publishedAt, input.nowMs);

  const breakdown: ScoreBreakdown = {
    semanticSimilarity: clamp100(semanticSimilarity),
    topicMatch: clamp100(topicEval.score),
    conceptMatch: clamp100(conceptEval.score),
    userInterestMatch: clamp100(interestEval.score),
    educationalQuality: clamp100(educationalQuality),
    freshnessDiversity: clamp100(freshnessDiversity),
  };

  const weightedBase =
    breakdown.semanticSimilarity * weights.semanticSimilarity +
    breakdown.topicMatch * weights.topicMatch +
    breakdown.conceptMatch * weights.conceptMatch +
    breakdown.userInterestMatch * weights.userInterestMatch +
    breakdown.educationalQuality * weights.educationalQuality +
    breakdown.freshnessDiversity * weights.freshnessDiversity;
  const verticalPriorityBonus = resolveVideoIsVertical(input.video)
    ? VERTICAL_SHORTS_PRIORITY_BONUS
    : 0;
  const finalScore = clamp100(weightedBase + verticalPriorityBonus);

  const matchType: ScoredCandidate['matchType'] =
    topicEval.matchType === 'DIRECT_TOPIC'
      ? 'DIRECT_TOPIC'
      : topicEval.matchType === 'SUBTOPIC'
        ? 'SUBTOPIC'
        : conceptEval.score >= 60
          ? 'CONCEPT'
          : semanticSimilarity >= 70
            ? 'SEMANTIC'
            : topicEval.matchType === 'RELATED_TOPIC'
              ? 'RELATED_TOPIC'
              : 'SEMANTIC';

  const { reasons, reasonsAr } = buildExplainableReasons({
    breakdown,
    matchType,
    matchedTopic: topicEval.matchedTopic,
    matchedConcept: conceptEval.matchedConcept,
    matchedInterest: interestEval.matchedInterest,
    sourceMode: 'DOCUMENT_MODE',
  });

  return {
    video: input.video,
    score: finalScore,
    finalRankingScore: finalScore,
    diversityPenalty: 0,
    breakdown,
    matchedTopic: topicEval.matchedTopic,
    matchedConcept: conceptEval.matchedConcept,
    matchType,
    semanticSource,
    confidence,
    reasons,
    reasonsAr,
    sourceMode: 'DOCUMENT_MODE',
    isFallbackLanguage: Boolean(input.isFallbackLanguage),
  };
}
