import { z } from 'zod';
import type { CanonicalVideo, ContentLanguage, DifficultyLevel, SourceAnalysis } from '../contracts.ts';

// ============================================================================
// Phase B — Recommendation Domain Types, Configurable Thresholds & Schemas
// ============================================================================

export type FeedMode =
  | 'INTEREST_MODE'
  | 'DOCUMENT_ANALYZING'
  | 'DOCUMENT_MODE'
  | 'FALLBACK_PREPARING'
  | 'DOCUMENT_CONTENT_EXHAUSTED';

export type FeedTransitionReason =
  | 'DOCUMENT_UPLOAD_STARTED'
  | 'DOCUMENT_READY'
  | 'DOCUMENT_ANALYSIS_FAILED'
  | 'LOW_RELEVANCE_DETECTED'
  | 'LOW_RELEVANCE_CONFIRMED'
  | 'NO_VALID_DOCUMENT_VIDEOS'
  | 'PROVIDER_LIMITATIONS'
  | 'RELEVANCE_RECOVERED'
  | 'RETURN_TO_DOCUMENT'
  | 'MANUAL_SWITCH_TO_INTEREST'
  | 'MANUAL_SWITCH_TO_DOCUMENT';

export type RecommendationEventType =
  | 'VIDEO_IMPRESSION'
  | 'VIDEO_STARTED'
  | 'WATCH_DURATION'
  | 'VIDEO_COMPLETED'
  | 'VIDEO_SKIPPED'
  | 'VIDEO_LIKED'
  | 'VIDEO_SAVED'
  | 'VIDEO_SHARED'
  | 'NOT_INTERESTED'
  | 'FEED_MODE_CHANGED';

export interface DocumentScoringWeights {
  semanticSimilarity: number;
  topicMatch: number;
  conceptMatch: number;
  userInterestMatch: number;
  educationalQuality: number;
  freshnessDiversity: number;
}

export interface InterestScoringWeights {
  specializationMatch: number;
  interestMatch: number;
  behavioralAffinity: number;
  educationalQuality: number;
  freshnessDiversity: number;
}

export interface AdaptiveFeedConfig {
  minAcceptedRelevanceScore: number; // default 65
  healthyRelevanceTarget: number; // default 75
  returnToDocumentRelevanceTarget: number; // hysteresis > leave threshold, default 78
  lowRelevanceConfirmationBatches: number; // default 3 consecutive batches
  minFallbackBatchSize: number; // default 2
  minReturnBatchSize: number; // default 2
  transitionCooldownMs: number; // default 5 minutes
  maxDurationSeconds: number; // strict 120 seconds default
  diversityPenaltyWeight: number; // contextual penalty multiplier (0..25)
  documentWeights: DocumentScoringWeights;
  interestWeights: InterestScoringWeights;
}

export const DEFAULT_DOCUMENT_SCORING_WEIGHTS: DocumentScoringWeights = {
  semanticSimilarity: 0.35,
  topicMatch: 0.25,
  conceptMatch: 0.15,
  userInterestMatch: 0.10,
  educationalQuality: 0.10,
  freshnessDiversity: 0.05,
};

export const DEFAULT_INTEREST_SCORING_WEIGHTS: InterestScoringWeights = {
  specializationMatch: 0.30,
  interestMatch: 0.30,
  behavioralAffinity: 0.20,
  educationalQuality: 0.12,
  freshnessDiversity: 0.08,
};

export const STRICT_MAX_VIDEO_DURATION_SECONDS = 120;

export const DEFAULT_ADAPTIVE_CONFIG: AdaptiveFeedConfig = {
  minAcceptedRelevanceScore: 65,
  healthyRelevanceTarget: 75,
  returnToDocumentRelevanceTarget: 78,
  lowRelevanceConfirmationBatches: 3,
  minFallbackBatchSize: 2,
  minReturnBatchSize: 2,
  transitionCooldownMs: 5 * 60 * 1000,
  maxDurationSeconds: STRICT_MAX_VIDEO_DURATION_SECONDS,
  diversityPenaltyWeight: 8,
  documentWeights: DEFAULT_DOCUMENT_SCORING_WEIGHTS,
  interestWeights: DEFAULT_INTEREST_SCORING_WEIGHTS,
};

// ---- User Preference Profile (Section 3) ----

export interface ExplicitContentPreferences {
  preferredLanguages: Array<'en' | 'ar'>;
  preferredDifficulty: DifficultyLevel | 'ANY';
  maxDurationSeconds: number;
}

export interface RecommendationSettings {
  adaptiveFallbackEnabled: boolean;
  diversityLevel: 'BALANCED' | 'FOCUSED' | 'HIGH';
  excludeWatchedVideos: boolean;
}

export interface UserPreferenceProfile {
  userId: string;
  academicSpecialization: string;
  selectedInterests: string[];
  preferredLearningTopics: string[];
  excludedTopics: string[];
  contentPreferences: ExplicitContentPreferences;
  recommendationSettings: RecommendationSettings;
  updatedAt: string;
}

export const ACADEMIC_SPECIALIZATIONS: Array<{ id: string; labelEn: string; labelAr: string }> = [
  { id: 'Computer Science', labelEn: 'Computer Science', labelAr: 'علوم الحاسوب' },
  { id: 'Software Engineering', labelEn: 'Software Engineering', labelAr: 'هندسة البرمجيات' },
  { id: 'Artificial Intelligence & Data Science', labelEn: 'AI & Data Science', labelAr: 'الذكاء الاصطناعي وعلوم البيانات' },
  { id: 'Mathematics', labelEn: 'Mathematics', labelAr: 'الرياضيات' },
  { id: 'Biology & Life Sciences', labelEn: 'Biology & Life Sciences', labelAr: 'الأحياء وعلوم الحياة' },
  { id: 'Physics & Engineering', labelEn: 'Physics & Engineering', labelAr: 'الفيزياء والهندسة' },
  { id: 'Chemistry', labelEn: 'Chemistry', labelAr: 'الكيمياء' },
  { id: 'Medicine & Health', labelEn: 'Medicine & Health', labelAr: 'الطب والصحة' },
  { id: 'Economics & Finance', labelEn: 'Economics & Finance', labelAr: 'الاقتصاد والمالية' },
  { id: 'General Studies', labelEn: 'General Studies', labelAr: 'دراسات عامة' },
];

export const INTEREST_TOPIC_CATALOG: Array<{ id: string; labelEn: string; labelAr: string }> = [
  { id: 'Machine Learning', labelEn: 'Machine Learning', labelAr: 'تعلم الآلة' },
  { id: 'Database Systems', labelEn: 'Database Systems', labelAr: 'قواعد البيانات' },
  { id: 'Algorithms & Data Structures', labelEn: 'Algorithms & Data Structures', labelAr: 'الخوارزميات وهياكل البيانات' },
  { id: 'Web Development', labelEn: 'Web Development', labelAr: 'تطوير الويب' },
  { id: 'Calculus & Linear Algebra', labelEn: 'Calculus & Linear Algebra', labelAr: 'التفاضل والجبر الخطي' },
  { id: 'Cell Biology & Genetics', labelEn: 'Cell Biology & Genetics', labelAr: 'بيولوجيا الخلية والوراثة' },
  { id: 'Quantum & Classical Physics', labelEn: 'Physics', labelAr: 'الفيزياء' },
  { id: 'Organic Chemistry', labelEn: 'Chemistry', labelAr: 'الكيمياء' },
  { id: 'Cybersecurity & Networks', labelEn: 'Cybersecurity & Networks', labelAr: 'الأمن السيبراني والشبكات' },
  { id: 'System Design', labelEn: 'System Design', labelAr: 'تصميم الأنظمة' },
  { id: 'Microeconomics', labelEn: 'Economics', labelAr: 'الاقتصاد' },
  { id: 'Neuroscience & Psychology', labelEn: 'Neuroscience', labelAr: 'علم الأعصاب' },
];

const CleanTagSchema = z
  .string()
  .trim()
  .min(2)
  .max(60)
  .refine((val) => !/[<>]/.test(val), 'Invalid characters');

export const UpdateUserPreferencesSchema = z.object({
  academicSpecialization: z
    .string()
    .trim()
    .max(80)
    .refine((val) => !/[<>]/.test(val), 'Invalid characters')
    .optional(),
  selectedInterests: z.array(CleanTagSchema).max(20).optional(),
  preferredLearningTopics: z.array(CleanTagSchema).max(20).optional(),
  excludedTopics: z.array(CleanTagSchema).max(20).optional(),
  contentPreferences: z
    .object({
      preferredLanguages: z.array(z.enum(['en', 'ar'])).min(1).max(2).optional(),
      preferredDifficulty: z.enum(['BEGINNER', 'INTERMEDIATE', 'ADVANCED', 'ANY']).optional(),
      maxDurationSeconds: z.number().int().min(15).max(STRICT_MAX_VIDEO_DURATION_SECONDS).optional(),
    })
    .optional(),
  recommendationSettings: z
    .object({
      adaptiveFallbackEnabled: z.boolean().optional(),
      diversityLevel: z.enum(['BALANCED', 'FOCUSED', 'HIGH']).optional(),
      excludeWatchedVideos: z.boolean().optional(),
    })
    .optional(),
});

export type UpdateUserPreferencesInput = z.infer<typeof UpdateUserPreferencesSchema>;

export function createDefaultUserPreferences(
  userId: string,
  preferredLocale: 'en' | 'ar' = 'en',
): UserPreferenceProfile {
  return {
    userId,
    academicSpecialization: '',
    selectedInterests: [],
    preferredLearningTopics: [],
    excludedTopics: [],
    contentPreferences: {
      preferredLanguages: preferredLocale === 'ar' ? ['ar', 'en'] : ['en'],
      preferredDifficulty: 'ANY',
      maxDurationSeconds: STRICT_MAX_VIDEO_DURATION_SECONDS,
    },
    recommendationSettings: {
      adaptiveFallbackEnabled: true,
      diversityLevel: 'BALANCED',
      excludeWatchedVideos: false,
    },
    updatedAt: new Date().toISOString(),
  };
}

// ---- Document Intelligence Profile (Section 4) ----

export const DocumentProfileSchema = z.object({
  contentHash: z.string().trim().min(8).max(128),
  primaryTopic: z.string().trim().min(2).max(120),
  topics: z.array(z.string().trim().min(2).max(80)).min(1).max(10),
  subtopics: z.array(z.string().trim().min(2).max(80)).max(10),
  concepts: z.array(z.string().trim().min(2).max(80)).min(1).max(15),
  keywords: z.array(z.string().trim().min(2).max(60)).min(1).max(20),
  prerequisites: z.array(z.string().trim().min(2).max(80)).max(8),
  language: z.enum(['en', 'ar', 'mixed']),
  confidence: z.number().min(0).max(1),
  embedding: z.array(z.number().finite()).nullable().optional(),
  embeddingModel: z.string().nullable().optional(),
  createdAt: z.string().optional(),
});

export type DocumentProfile = z.infer<typeof DocumentProfileSchema>;

export function deriveDocumentProfileFromAnalysis(
  contentHash: string,
  analysis: SourceAnalysis,
  options: {
    prerequisites?: string[];
    confidence?: number;
    embedding?: number[] | null;
    embeddingModel?: string | null;
  } = {},
): DocumentProfile {
  const topics = Array.from(
    new Set([analysis.topic, ...analysis.subtopics].map((t) => t.trim()).filter((t) => t.length >= 2)),
  ).slice(0, 10);

  return {
    contentHash,
    primaryTopic: analysis.topic.trim(),
    topics: topics.length > 0 ? topics : [analysis.topic.trim()],
    subtopics: analysis.subtopics.slice(0, 10),
    concepts: analysis.concepts.slice(0, 15),
    keywords: analysis.keywords.slice(0, 20),
    prerequisites: (options.prerequisites ?? []).slice(0, 8),
    language: analysis.language as ContentLanguage,
    confidence: Math.max(0, Math.min(1, Number((options.confidence ?? 0.88).toFixed(3)))),
    embedding: options.embedding ?? null,
    embeddingModel: options.embeddingModel ?? null,
    createdAt: new Date().toISOString(),
  };
}

// ---- Behavioral Interaction Event (Section 16) ----

export const RecommendationEventSchema = z.object({
  videoId: z.string().trim().min(1).max(80).optional(),
  sessionId: z.string().trim().min(1).max(80).nullable().optional(),
  eventType: z.enum([
    'VIDEO_IMPRESSION',
    'VIDEO_STARTED',
    'WATCH_DURATION',
    'VIDEO_COMPLETED',
    'VIDEO_SKIPPED',
    'VIDEO_LIKED',
    'VIDEO_SAVED',
    'VIDEO_SHARED',
    'NOT_INTERESTED',
    'FEED_MODE_CHANGED',
  ]),
  watchSeconds: z.number().min(0).max(3600).optional(),
  metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
});

export type RecommendationEventInput = z.infer<typeof RecommendationEventSchema>;

export interface StoredVideoInteraction {
  id: string;
  userId: string;
  videoId: string | null;
  sessionId: string | null;
  eventType: RecommendationEventType;
  watchSeconds: number;
  metadata: Record<string, string | number | boolean | null>;
  createdAt: string;
}

// ---- Scoring & Ranking Outputs (Sections 7, 8, 10) ----

export interface ScoreBreakdown {
  semanticSimilarity: number; // 0..100
  topicMatch: number; // 0..100
  conceptMatch: number; // 0..100
  userInterestMatch: number; // 0..100
  educationalQuality: number; // 0..100
  freshnessDiversity: number; // 0..100
}

export interface ScoredCandidate {
  video: CanonicalVideo;
  score: number; // 0..100 final relevance score
  finalRankingScore: number; // score - diversityPenalty
  diversityPenalty: number;
  breakdown: ScoreBreakdown;
  matchedTopic: string;
  matchedConcept: string;
  matchType: 'DIRECT_TOPIC' | 'SUBTOPIC' | 'CONCEPT' | 'SEMANTIC' | 'RELATED_TOPIC' | 'INTEREST';
  semanticSource: 'embedding' | 'metadata_fallback';
  confidence: number; // 0..1
  reasons: string[];
  reasonsAr: string[];
  sourceMode: 'DOCUMENT_MODE' | 'INTEREST_MODE';
  isFallbackLanguage: boolean;
}

export interface AdaptiveTransitionNotification {
  transitionId: string;
  fromMode: FeedMode;
  toMode: FeedMode;
  reason: FeedTransitionReason;
  messageEn: string;
  messageAr: string;
  canReturnToDocument: boolean;
  createdAt: string;
}

export interface FeedSessionState {
  id: string;
  userId: string;
  activeDocumentSessionId: string | null;
  currentMode: FeedMode;
  consecutiveLowBatches: number;
  lastTransitionAt: string | null;
  lastTransitionReason: FeedTransitionReason | null;
  lastNotifiedTransitionId: string | null;
  fallbackPreparedCount: number;
  updatedAt: string;
}

export interface FeedModeTransitionRecord {
  id: string;
  feedSessionId: string;
  userId: string;
  fromMode: FeedMode;
  toMode: FeedMode;
  reason: FeedTransitionReason;
  batchAvgRelevance: number | null;
  candidateCount: number;
  notificationEn: string | null;
  notificationAr: string | null;
  createdAt: string;
}
