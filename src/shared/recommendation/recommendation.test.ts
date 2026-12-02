import assert from 'node:assert/strict';
import test from 'node:test';
import type { CanonicalVideo } from '../contracts.js';
import {
  applyExplicitModeTransition,
  buildBehavioralProfile,
  buildInterestDiscoveryQueries,
  computeEmbeddingCosineScore,
  createDefaultUserPreferences,
  createInitialFeedSessionState,
  DEFAULT_ADAPTIVE_CONFIG,
  DEFAULT_DOCUMENT_SCORING_WEIGHTS,
  type DocumentProfile,
  evaluateHierarchicalTopicMatch,
  FALLBACK_NOTIFICATION_COPY,
  isValidFeedTransition,
  processDocumentBatchAdaptive,
  rankWithContextualDiversity,
  scoreAndRankInterestCandidates,
  scoreDocumentCandidate,
  type ScoredCandidate,
  STRICT_MAX_VIDEO_DURATION_SECONDS,
  UpdateUserPreferencesSchema,
  validateCandidateBatch,
  validateCandidateVideo,
  validateDocumentScoringWeights,
  validateInterestScoringWeights,
} from './index.js';

function makeVideo(overrides: Partial<CanonicalVideo> = {}): CanonicalVideo {
  const extId = overrides.externalVideoId ?? 'vid00000001';
  return {
    id: overrides.id ?? `v-${extId}`,
    provider: 'YOUTUBE',
    externalVideoId: extId,
    title: 'SQL Indexes Explained in 60 Seconds #shorts',
    description:
      'A clear educational tutorial explaining relational database B-tree indexes, query optimization, and primary keys.',
    channelId: 'ch-db-academy',
    channelTitle: 'Database Academy',
    thumbnailUrl: `https://i.ytimg.com/vi/${extId}/hqdefault.jpg`,
    durationSeconds: 60,
    language: 'en',
    publishedAt: '2026-06-01T00:00:00.000Z',
    viewCount: 25_000,
    embeddable: true,
    externalUrl: `https://www.youtube.com/watch?v=${extId}`,
    cachedAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  };
}

const sqlDocumentProfile: DocumentProfile = {
  contentHash: 'hash-sql-indexes-doc-001',
  primaryTopic: 'SQL',
  topics: ['SQL', 'Relational Databases', 'Database Systems'],
  subtopics: ['SQL Indexes', 'Transactions'],
  concepts: ['B-Tree Index', 'Primary Key', 'Query Optimization', 'JOIN'],
  keywords: ['sql', 'index', 'database', 'relational', 'btree', 'query', 'table'],
  prerequisites: ['Relational Databases'],
  language: 'en',
  confidence: 0.92,
  embedding: null,
  embeddingModel: null,
};

// ============================================================================
// 1. SCORING & HIERARCHICAL TOPIC MATCHING TESTS
// ============================================================================

test('Document scoring weights validation enforces sum === 1.0 and rejects negative/invalid weights', () => {
  assert.equal(validateDocumentScoringWeights(DEFAULT_DOCUMENT_SCORING_WEIGHTS).valid, true);
  assert.equal(
    validateDocumentScoringWeights({
      ...DEFAULT_DOCUMENT_SCORING_WEIGHTS,
      semanticSimilarity: 0.5,
    }).valid,
    false,
  );
  assert.equal(
    validateDocumentScoringWeights({
      semanticSimilarity: -0.1,
      topicMatch: 0.4,
      conceptMatch: 0.3,
      userInterestMatch: 0.2,
      educationalQuality: 0.1,
      freshnessDiversity: 0.1,
    }).valid,
    false,
  );
  assert.equal(
    validateInterestScoringWeights({
      specializationMatch: 0.3,
      interestMatch: 0.3,
      behavioralAffinity: 0.2,
      educationalQuality: 0.12,
      freshnessDiversity: 0.08,
    }).valid,
    true,
  );
});

test('Hierarchical topic matching scores Direct > Subtopic > Related Topic > Unrelated', () => {
  const direct = evaluateHierarchicalTopicMatch({
    primaryTopic: 'Relational Databases',
    subtopics: ['SQL', 'Transactions'],
    candidateText: 'Relational Databases fundamentals and schema design explained',
  });
  const subtopic = evaluateHierarchicalTopicMatch({
    primaryTopic: 'Relational Databases',
    subtopics: ['SQL', 'Transactions'],
    candidateText: 'SQL query clauses and foreign keys tutorial',
  });
  const related = evaluateHierarchicalTopicMatch({
    primaryTopic: 'SQL',
    subtopics: ['Indexes'],
    candidateText: 'Database Systems overview and ACID storage engines',
  });
  const unrelated = evaluateHierarchicalTopicMatch({
    primaryTopic: 'SQL',
    subtopics: ['Indexes'],
    candidateText: 'Best homemade sourdough bread baking tips',
  });

  assert.equal(direct.matchType, 'DIRECT_TOPIC');
  assert.equal(subtopic.matchType, 'SUBTOPIC');
  assert.equal(related.matchType, 'RELATED_TOPIC');
  assert.equal(unrelated.matchType, 'NONE');
  assert.ok(direct.score > subtopic.score);
  assert.ok(subtopic.score > related.score);
  assert.ok(related.score > unrelated.score);
});

test('Document scoring ranks direct topic + concept match higher than loosely related or unrelated video', () => {
  const directVideo = makeVideo({
    externalVideoId: 'sqlDirect01',
    title: 'SQL B-Tree Index & Query Optimization Explained #shorts',
    description:
      'Step-by-step SQL tutorial covering B-Tree Index, Primary Key lookups, and relational database query optimization.',
    durationSeconds: 75,
  });

  const relatedVideo = makeVideo({
    externalVideoId: 'dbRelated02',
    title: 'Database Systems Architecture Overview',
    description: 'High-level introduction to storage engines and database systems.',
    durationSeconds: 85,
  });

  const unrelatedVideo = makeVideo({
    externalVideoId: 'cookUnrel03',
    title: '1-Minute Chocolate Cake Recipe',
    description: 'Quick baking hack for dessert lovers.',
    channelTitle: 'Quick Kitchen',
    durationSeconds: 55,
  });

  const sDirect = scoreDocumentCandidate({ video: directVideo, profile: sqlDocumentProfile });
  const sRelated = scoreDocumentCandidate({ video: relatedVideo, profile: sqlDocumentProfile });
  const sUnrelated = scoreDocumentCandidate({ video: unrelatedVideo, profile: sqlDocumentProfile });

  assert.ok(sDirect.score > sRelated.score, `Expected direct (${sDirect.score}) > related (${sRelated.score})`);
  assert.ok(sRelated.score > sUnrelated.score, `Expected related (${sRelated.score}) > unrelated (${sUnrelated.score})`);
  assert.ok(sDirect.score >= 65, `Expected direct video >= 65, got ${sDirect.score}`);
  assert.ok(sUnrelated.score < 40, `Expected unrelated video < 40, got ${sUnrelated.score}`);

  // Explainable reasons are bilingual and grounded in actual match signals
  assert.ok(sDirect.reasons.length >= 1);
  assert.ok(sDirect.reasonsAr.length >= 1);
  assert.equal(sDirect.semanticSource, 'metadata_fallback');
});

test('Embedding cosine similarity calculates exact 0-100 score and marks semanticSource=embedding', () => {
  assert.equal(computeEmbeddingCosineScore([1, 0, 0], [1, 0, 0]), 100);
  assert.equal(computeEmbeddingCosineScore([1, 0, 0], [0, 1, 0]), 0);
  assert.equal(computeEmbeddingCosineScore([1, 1], [1, 0, 0]), null);
  assert.equal(computeEmbeddingCosineScore(null, [1, 0]), null);

  const profileWithEmbedding: DocumentProfile = {
    ...sqlDocumentProfile,
    embedding: [0.9, 0.3, 0.1, 0.05],
    embeddingModel: 'gemini-embedding-2',
  };

  const scoredWithVec = scoreDocumentCandidate({
    video: makeVideo({ externalVideoId: 'vecMatch001' }),
    profile: profileWithEmbedding,
    videoEmbedding: [0.88, 0.32, 0.09, 0.04],
  });

  assert.equal(scoredWithVec.semanticSource, 'embedding');
  assert.ok(scoredWithVec.breakdown.semanticSimilarity >= 98);
  assert.ok(scoredWithVec.confidence >= 0.75);
});

// ============================================================================
// 2. STRICT VIDEO VALIDATION TESTS (<= 120 SECONDS)
// ============================================================================

test('Strict video validation accepts <= 120s and rejects > 120s, unknown duration, invalid URL/ID, unavailable, duplicates, watched, excluded', () => {
  // Valid < 120s
  assert.equal(validateCandidateVideo(makeVideo({ durationSeconds: 58 })).valid, true);

  // Valid === 120s exact boundary
  assert.equal(
    validateCandidateVideo(makeVideo({ durationSeconds: STRICT_MAX_VIDEO_DURATION_SECONDS })).valid,
    true,
  );

  // Rejected > 120s
  const tooLong121 = validateCandidateVideo(makeVideo({ durationSeconds: 121 }));
  assert.equal(tooLong121.valid, false);
  assert.equal(tooLong121.reason, 'DURATION_EXCEEDS_MAX');

  const tooLong300 = validateCandidateVideo(makeVideo({ durationSeconds: 300 }));
  assert.equal(tooLong300.valid, false);
  assert.equal(tooLong300.reason, 'DURATION_EXCEEDS_MAX');

  // Rejected unknown / 0 / NaN / missing duration
  assert.equal(validateCandidateVideo(makeVideo({ durationSeconds: 0 })).reason, 'UNKNOWN_DURATION');
  assert.equal(validateCandidateVideo(makeVideo({ durationSeconds: Number.NaN })).reason, 'UNKNOWN_DURATION');
  assert.equal(
    validateCandidateVideo({ ...makeVideo(), durationSeconds: undefined }).reason,
    'UNKNOWN_DURATION',
  );

  // Rejected invalid URL, invalid ID, invalid source, unavailable video
  assert.equal(
    validateCandidateVideo(makeVideo({ externalUrl: 'javascript:alert(1)' })).reason,
    'INVALID_URL',
  );
  assert.equal(
    validateCandidateVideo(makeVideo({ externalVideoId: 'bad-id' })).reason,
    'INVALID_VIDEO_ID',
  );
  assert.equal(
    validateCandidateVideo({ ...makeVideo(), provider: 'TIKTOK' as never }).reason,
    'INVALID_SOURCE',
  );
  assert.equal(
    validateCandidateVideo(makeVideo({ embeddable: false })).reason,
    'UNAVAILABLE_VIDEO',
  );

  // Batch validation rejects duplicates, watched, not interested, and excluded topics
  const v1 = makeVideo({ externalVideoId: 'dupValid001', title: 'SQL Joins Explained' });
  const v1Dup = makeVideo({ externalVideoId: 'dupValid001', title: 'SQL Joins Explained' });
  const vWatched = makeVideo({ externalVideoId: 'watched0002', title: 'SQL Indexes Tutorial' });
  const vNotInt = makeVideo({ externalVideoId: 'notInt00003', title: 'SQL Views Guide' });
  const vExcluded = makeVideo({ externalVideoId: 'excluded004', title: 'Crypto Trading Basics' });

  const batch = validateCandidateBatch(
    [{ video: v1 }, { video: v1Dup }, { video: vWatched }, { video: vNotInt }, { video: vExcluded }],
    {
      maxDurationSeconds: 120,
      excludeWatched: true,
      watchedVideoIds: new Set([vWatched.id]),
      notInterestedVideoIds: new Set([vNotInt.id]),
      excludedTopics: ['crypto'],
    },
  );

  assert.equal(batch.valid.length, 1);
  assert.equal(batch.valid[0].video.externalVideoId, 'dupValid001');
  assert.deepEqual(
    batch.rejected.map((r) => r.reason),
    ['DUPLICATE_VIDEO', 'ALREADY_WATCHED', 'NOT_INTERESTED', 'EXCLUDED_TOPIC'],
  );
});

// ============================================================================
// 3. RANKING & CONTEXTUAL DIVERSITY TESTS
// ============================================================================

test('Contextual diversity ranker enforces relevance floor, avoids consecutive repetition, and does not permanently ban topics', () => {
  const makeScored = (
    extId: string,
    score: number,
    concept: string,
    channelId: string,
  ): ScoredCandidate => ({
    video: makeVideo({ externalVideoId: extId, channelId }),
    score,
    finalRankingScore: score,
    diversityPenalty: 0,
    breakdown: {
      semanticSimilarity: score,
      topicMatch: score,
      conceptMatch: score,
      userInterestMatch: 70,
      educationalQuality: 80,
      freshnessDiversity: 85,
    },
    matchedTopic: 'SQL',
    matchedConcept: concept,
    matchType: 'DIRECT_TOPIC',
    semanticSource: 'metadata_fallback',
    confidence: 0.85,
    reasons: ['Matches topic'],
    reasonsAr: ['يطابق الموضوع'],
    sourceMode: 'DOCUMENT_MODE',
    isFallbackLanguage: false,
  });

  const candidates = [
    makeScored('a0000000001', 90, 'B-Tree Index', 'ch-A'),
    makeScored('a0000000002', 89, 'B-Tree Index', 'ch-A'), // same concept & channel
    makeScored('b0000000003', 86, 'Transactions', 'ch-B'), // diverse concept & channel
    makeScored('c0000000004', 84, 'Query Optimization', 'ch-C'),
    makeScored('low00000005', 45, 'Unrelated', 'ch-D'), // below floor 65
  ];

  const ranked = rankWithContextualDiversity(candidates, {
    minRelevanceScore: 65,
    diversityPenaltyWeight: 8,
    diversityWindowSize: 3,
  });

  // Unrelated low-relevance candidate must be excluded
  assert.equal(ranked.length, 4);
  assert.ok(ranked.every((item) => item.score >= 65));

  // Position 1 is highest relevance; Position 2 should prefer diverse Transactions over consecutive B-Tree Index from same channel
  assert.equal(ranked[0].video.externalVideoId, 'a0000000001');
  assert.equal(ranked[1].video.externalVideoId, 'b0000000003');

  // Second B-Tree Index is still placed later (contextual penalty, NOT permanent ban)
  assert.ok(ranked.some((item) => item.video.externalVideoId === 'a0000000002'));
  assert.ok(ranked.find((item) => item.video.externalVideoId === 'a0000000002')!.diversityPenalty > 0);
});

// ============================================================================
// 4. INTEREST-BASED RECOMMENDATION ENGINE TESTS (0 DOCUMENTS)
// ============================================================================

test('Interest-based engine builds multi-angle queries and ranks videos with 0 uploaded documents', () => {
  const prefs = {
    ...createDefaultUserPreferences('user-1', 'en'),
    academicSpecialization: 'Computer Science',
    selectedInterests: ['Machine Learning', 'Algorithms & Data Structures'],
    preferredLearningTopics: ['Neural Networks'],
    excludedTopics: ['Finance'],
  };

  const queries = buildInterestDiscoveryQueries(prefs, 1, 3);
  assert.equal(queries.length, 3);
  assert.ok(queries.every((q) => q.query.includes('#shorts')));
  assert.ok(queries.every((q) => !q.query.toLowerCase().includes('finance')));

  const mlVideo = makeVideo({
    externalVideoId: 'mlShort0001',
    title: 'Machine Learning Neural Networks Explained #shorts',
    description: 'Clear computer science tutorial on neural networks and machine learning basics.',
    durationSeconds: 58,
  });
  const financeExcluded = makeVideo({
    externalVideoId: 'finExcl0002',
    title: 'Personal Finance Tips in 60s',
    description: 'Finance investing guide.',
    durationSeconds: 60,
  });
  const tooLongMl = makeVideo({
    externalVideoId: 'mlLong00003',
    title: 'Full Machine Learning Lecture',
    description: 'Deep learning lecture.',
    durationSeconds: 240,
  });

  const behavioral = buildBehavioralProfile([], []);
  const ranked = scoreAndRankInterestCandidates({
    candidates: [
      { video: mlVideo, topicHint: 'Machine Learning' },
      { video: financeExcluded, topicHint: 'Finance' },
      { video: tooLongMl, topicHint: 'Machine Learning' },
    ],
    preferences: prefs,
    behavioralProfile: behavioral,
  });

  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].video.externalVideoId, 'mlShort0001');
  assert.equal(ranked[0].sourceMode, 'INTEREST_MODE');
  assert.ok(ranked[0].reasons.length >= 1);
});

// ============================================================================
// 5. ADAPTIVE FEED STATE MACHINE & RELEVANCE MONITOR TESTS
// ============================================================================

test('Adaptive state machine retains DOCUMENT_MODE on healthy batches, prepares silently, and transitions after 3 consecutive low batches', () => {
  const makeBatch = (avgScore: number): ScoredCandidate[] =>
    [1, 2, 3].map((i) => ({
      video: makeVideo({ externalVideoId: `b${avgScore}000000${i}` }),
      score: avgScore,
      finalRankingScore: avgScore,
      diversityPenalty: 0,
      breakdown: {
        semanticSimilarity: avgScore,
        topicMatch: avgScore,
        conceptMatch: avgScore,
        userInterestMatch: 60,
        educationalQuality: 75,
        freshnessDiversity: 80,
      },
      matchedTopic: 'SQL',
      matchedConcept: 'Indexes',
      matchType: 'DIRECT_TOPIC',
      semanticSource: 'metadata_fallback',
      confidence: 0.85,
      reasons: ['Matches topic'],
      reasonsAr: ['يطابق الموضوع'],
      sourceMode: 'DOCUMENT_MODE',
      isFallbackLanguage: false,
    }));

  const t0 = Date.parse('2026-11-30T10:00:00.000Z');
  let state = createInitialFeedSessionState('user-1', 'doc-session-1', 'DOCUMENT_MODE');

  // Healthy batch -> remains in DOCUMENT_MODE
  const healthy = processDocumentBatchAdaptive({
    state,
    batchCandidates: makeBatch(82),
    nowMs: t0,
  });
  assert.equal(healthy.toMode, 'DOCUMENT_MODE');
  assert.equal(healthy.transitioned, false);
  assert.equal(healthy.notification, null);
  state = healthy.nextState;

  // Low batch #1 -> silently enters FALLBACK_PREPARING, prepares interest candidates, NO notification!
  const low1 = processDocumentBatchAdaptive({
    state,
    batchCandidates: makeBatch(48),
    nowMs: t0 + 10_000,
  });
  assert.equal(low1.toMode, 'FALLBACK_PREPARING');
  assert.equal(low1.prepareInterestFallback, true);
  assert.equal(low1.notification, null);
  assert.equal(low1.nextState.consecutiveLowBatches, 1);
  state = low1.nextState;

  // Recovery test: if a healthy batch arrives before 3 low batches, recovers cleanly to DOCUMENT_MODE
  const recovered = processDocumentBatchAdaptive({
    state,
    batchCandidates: makeBatch(80),
    nowMs: t0 + 20_000,
  });
  assert.equal(recovered.toMode, 'DOCUMENT_MODE');
  assert.equal(recovered.nextState.consecutiveLowBatches, 0);
  assert.equal(recovered.notification, null);

  // Now simulate 3 consecutive low batches after cooldown window
  state = recovered.nextState;
  const b1 = processDocumentBatchAdaptive({
    state,
    batchCandidates: makeBatch(50),
    nowMs: t0 + 10 * 60_000,
  });
  assert.equal(b1.toMode, 'FALLBACK_PREPARING');
  assert.equal(b1.notification, null);

  const b2 = processDocumentBatchAdaptive({
    state: b1.nextState,
    batchCandidates: makeBatch(45),
    nowMs: t0 + 11 * 60_000,
  });
  assert.equal(b2.toMode, 'FALLBACK_PREPARING');
  assert.equal(b2.nextState.consecutiveLowBatches, 2);
  assert.equal(b2.notification, null);

  // Batch #3 confirms sustained low relevance (after cooldown from entering FALLBACK_PREPARING)
  const b3 = processDocumentBatchAdaptive({
    state: b2.nextState,
    batchCandidates: makeBatch(40),
    nowMs: t0 + 16 * 60_000,
  });
  assert.equal(b3.transitioned, true);
  assert.equal(b3.toMode, 'INTEREST_MODE');
  assert.equal(b3.reason, 'LOW_RELEVANCE_CONFIRMED');
  assert.ok(b3.notification !== null);
  assert.equal(b3.notification!.messageEn, FALLBACK_NOTIFICATION_COPY.default.en);
  assert.equal(b3.notification!.messageAr, FALLBACK_NOTIFICATION_COPY.default.ar);
  assert.equal(b3.notification!.canReturnToDocument, true);

  // Cooldown prevents immediate bounce back to DOCUMENT_MODE even with 85 relevance
  const blockedReturn = processDocumentBatchAdaptive({
    state: b3.nextState,
    batchCandidates: makeBatch(85),
    nowMs: t0 + 17 * 60_000,
  });
  assert.equal(blockedReturn.toMode, 'INTEREST_MODE');
  assert.equal(blockedReturn.transitioned, false);

  // Hysteresis prevents bounce back after cooldown when relevance is only 72 (< 78 return threshold)
  const hysteresisBlocked = processDocumentBatchAdaptive({
    state: b3.nextState,
    batchCandidates: makeBatch(72),
    nowMs: t0 + 25 * 60_000,
  });
  assert.equal(hysteresisBlocked.toMode, 'INTEREST_MODE');
  assert.equal(hysteresisBlocked.transitioned, false);

  // After cooldown AND strong relevance (>= 78 with >= 2 candidates), returns cleanly to DOCUMENT_MODE
  const returned = processDocumentBatchAdaptive({
    state: b3.nextState,
    batchCandidates: makeBatch(84),
    nowMs: t0 + 25 * 60_000,
  });
  assert.equal(returned.transitioned, true);
  assert.equal(returned.toMode, 'DOCUMENT_MODE');
  assert.equal(returned.reason, 'RETURN_TO_DOCUMENT');
});

test('State machine rejects invalid transitions explicitly', () => {
  assert.equal(isValidFeedTransition('INTEREST_MODE', 'FALLBACK_PREPARING'), false);
  const state = createInitialFeedSessionState('u1', null, 'INTEREST_MODE');
  assert.throws(() =>
    applyExplicitModeTransition(state, 'FALLBACK_PREPARING', 'LOW_RELEVANCE_DETECTED'),
  );
});

// ============================================================================
// 6. USER PREFERENCES VALIDATION TESTS
// ============================================================================

test('UpdateUserPreferencesSchema enforces <= 120s max duration and rejects unsafe HTML tags', () => {
  const valid = UpdateUserPreferencesSchema.safeParse({
    academicSpecialization: 'Computer Science',
    selectedInterests: ['Machine Learning', 'Database Systems'],
    preferredLearningTopics: ['SQL Indexes'],
    excludedTopics: ['Politics'],
    contentPreferences: {
      preferredLanguages: ['en', 'ar'],
      preferredDifficulty: 'INTERMEDIATE',
      maxDurationSeconds: 120,
    },
    recommendationSettings: {
      adaptiveFallbackEnabled: true,
      diversityLevel: 'BALANCED',
      excludeWatchedVideos: true,
    },
  });
  assert.equal(valid.success, true);

  const overDuration = UpdateUserPreferencesSchema.safeParse({
    contentPreferences: { maxDurationSeconds: 180 },
  });
  assert.equal(overDuration.success, false);

  const unsafeTag = UpdateUserPreferencesSchema.safeParse({
    preferredLearningTopics: ['<script>alert(1)</script>'],
  });
  assert.equal(unsafeTag.success, false);

  assert.equal(DEFAULT_ADAPTIVE_CONFIG.maxDurationSeconds, 120);
});
