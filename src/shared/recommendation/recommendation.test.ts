import assert from 'node:assert/strict';
import test from 'node:test';
import type { CanonicalVideo } from '../contracts.ts';
import {
  applyExplicitModeTransition,
  buildBehavioralProfile,
  buildEnglishShortQueries,
  buildHybridArabicShortQueries,
  buildInterestDiscoveryQueries,
  computeEmbeddingCosineScore,
  containsArabicScript,
  createDefaultUserPreferences,
  createInitialFeedSessionState,
  DEFAULT_ADAPTIVE_CONFIG,
  DEFAULT_DOCUMENT_SCORING_WEIGHTS,
  detectArabicVideoSignals,
  type DocumentProfile,
  evaluateDifficultyMatchBonus,
  evaluateHierarchicalTopicMatch,
  FALLBACK_NOTIFICATION_COPY,
  isValidFeedTransition,
  passesInterestLanguageGate,
  processDocumentBatchAdaptive,
  rankWithContextualDiversity,
  resolveLanguagePreferenceMode,
  scoreAndRankInterestCandidates,
  scoreDocumentCandidate,
  type ScoredCandidate,
  STRICT_MAX_VIDEO_DURATION_SECONDS,
  UpdateUserPreferencesSchema,
  validateCandidateBatch,
  validateCandidateVideo,
  validateDocumentScoringWeights,
  validateInterestScoringWeights,
  VERTICAL_SHORTS_PRIORITY_BONUS,
} from './index.ts';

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

// ============================================================================
// 7. STRICT VERTICAL INTEREST MODE & VERTICAL-FIRST DOCUMENT MODE TESTS
// ============================================================================

test('validateCandidateVideo enforces NON_VERTICAL_VIDEO when requireVertical=true and accepts vertical signals', () => {
  const horizontal = makeVideo({
    externalVideoId: 'horiz000001',
    title: 'SQL Indexes Deep Dive',
    externalUrl: 'https://www.youtube.com/watch?v=horiz000001',
    isVertical: false,
    width: 200,
    height: 113,
  });
  const shortsUrl = makeVideo({
    externalVideoId: 'vertUrl0001',
    title: 'SQL Indexes Explained',
    externalUrl: 'https://www.youtube.com/shorts/vertUrl0001',
  });
  const hashtagShort = makeVideo({
    externalVideoId: 'vertTag0002',
    title: 'SQL Indexes Explained #shorts',
    externalUrl: 'https://www.youtube.com/watch?v=vertTag0002',
  });
  const oembedVertical = makeVideo({
    externalVideoId: 'vertOem0003',
    title: 'SQL Indexes Visualized',
    externalUrl: 'https://www.youtube.com/watch?v=vertOem0003',
    width: 113,
    height: 200,
  });

  const rejected = validateCandidateVideo(horizontal, { requireVertical: true });
  assert.equal(rejected.valid, false);
  assert.equal(rejected.reason, 'NON_VERTICAL_VIDEO');

  // When requireVertical is omitted/false (DOCUMENT_MODE), horizontal videos remain valid
  const allowedInDocMode = validateCandidateVideo(horizontal, { requireVertical: false });
  assert.equal(allowedInDocMode.valid, true);

  assert.equal(validateCandidateVideo(shortsUrl, { requireVertical: true }).valid, true);
  assert.equal(validateCandidateVideo(hashtagShort, { requireVertical: true }).valid, true);
  assert.equal(validateCandidateVideo(oembedVertical, { requireVertical: true }).valid, true);
});

test('scoreAndRankInterestCandidates strictly rejects all horizontal videos including liked/saved rare reappearances', () => {
  const prefs = {
    ...createDefaultUserPreferences('user-vertical', 'en'),
    academicSpecialization: 'Computer Science',
    selectedInterests: ['Database Systems', 'SQL'],
  };

  const horizontalHighRelevance = makeVideo({
    externalVideoId: 'horizInt001',
    title: 'SQL Database Systems Complete Overview',
    description: 'Deep dive into SQL indexes, relational databases, and Computer Science.',
    externalUrl: 'https://www.youtube.com/watch?v=horizInt001',
    isVertical: false,
    width: 200,
    height: 113,
    viewCount: 500_000,
  });
  const horizontalLiked = makeVideo({
    externalVideoId: 'horizInt002',
    title: 'SQL Query Optimization Masterclass',
    description: 'Database Systems tutorial.',
    externalUrl: 'https://www.youtube.com/watch?v=horizInt002',
    isVertical: false,
    width: 200,
    height: 113,
  });
  const verticalShort = makeVideo({
    externalVideoId: 'vertInt0003',
    title: 'SQL Indexes in 45 Seconds #shorts',
    description: 'Quick visual explanation of relational database indexes.',
    externalUrl: 'https://www.youtube.com/shorts/vertInt0003',
    isVertical: true,
    width: 113,
    height: 200,
  });

  const ranked = scoreAndRankInterestCandidates({
    candidates: [
      { video: horizontalHighRelevance, topicHint: 'SQL' },
      { video: horizontalLiked, topicHint: 'SQL' },
      { video: verticalShort, topicHint: 'SQL' },
    ],
    preferences: prefs,
    behavioralProfile: buildBehavioralProfile([], []),
    seenVideoIds: new Set([horizontalLiked.id, horizontalLiked.externalVideoId]),
    likedVideoIds: new Set([horizontalLiked.id, horizontalLiked.externalVideoId]),
    savedVideoIds: new Set([horizontalLiked.id, horizontalLiked.externalVideoId]),
    page: 2,
    seenHistoryOffset: 18,
    nowMs: Date.parse('2026-12-01T00:00:00.000Z'),
  });

  assert.deepEqual(
    ranked.map((c) => c.video.externalVideoId),
    ['vertInt0003'],
    'Only vertical Shorts may enter INTEREST_MODE ranked output',
  );
  assert.equal(ranked[0]?.video.isVertical, true);
});

test('DOCUMENT_MODE allows both orientations, applies +12 vertical priority boost capped at 100, and ranks vertical Shorts first on equal relevance', () => {
  const baseFields = {
    title: 'Relational Database B-Tree Indexes Explained',
    description: 'Clear explanation of SQL B-tree indexes, primary keys, and query optimization.',
    channelId: 'ch-db-1',
    channelTitle: 'Database Academy',
    durationSeconds: 75,
    viewCount: 15_000,
  };

  const horizontalDocVideo = makeVideo({
    ...baseFields,
    externalVideoId: 'docHoriz001',
    externalUrl: 'https://www.youtube.com/watch?v=docHoriz001',
    isVertical: false,
    width: 200,
    height: 113,
  });
  const verticalDocShort = makeVideo({
    ...baseFields,
    externalVideoId: 'docVert0002',
    externalUrl: 'https://www.youtube.com/shorts/docVert0002',
    isVertical: true,
    width: 113,
    height: 200,
  });

  const horizScored = scoreDocumentCandidate({
    video: horizontalDocVideo,
    profile: sqlDocumentProfile,
  });
  const vertScored = scoreDocumentCandidate({
    video: verticalDocShort,
    profile: sqlDocumentProfile,
  });

  assert.equal(VERTICAL_SHORTS_PRIORITY_BONUS, 12);
  assert.equal(
    vertScored.score,
    Math.min(100, horizScored.score + VERTICAL_SHORTS_PRIORITY_BONUS),
    'Vertical Short must receive +12 priority boost capped at 100 in scoreDocumentCandidate',
  );
  assert.ok(vertScored.score > horizScored.score || vertScored.score === 100);

  // Even if scores tie at the 100 cap, rankWithContextualDiversity puts vertical Shorts first
  const tiedHoriz: ScoredCandidate = {
    ...horizScored,
    score: 100,
    finalRankingScore: 100,
    video: { ...horizontalDocVideo, externalVideoId: 'AAA_Horiz01' },
  };
  const tiedVert: ScoredCandidate = {
    ...vertScored,
    score: 100,
    finalRankingScore: 100,
    video: { ...verticalDocShort, externalVideoId: 'ZZZ_Vert002' },
  };
  const rankedTie = rankWithContextualDiversity([tiedHoriz, tiedVert]);
  assert.equal(rankedTie[0]?.video.externalVideoId, 'ZZZ_Vert002');
  assert.equal(rankedTie[1]?.video.externalVideoId, 'AAA_Horiz01');

  // High-relevance horizontal video still outranks a weak/off-topic vertical Short
  const weakVertical = scoreDocumentCandidate({
    video: makeVideo({
      externalVideoId: 'docWeakV003',
      title: 'Quick Study Motivation #shorts',
      description: 'General study advice for exams.',
      externalUrl: 'https://www.youtube.com/shorts/docWeakV003',
      isVertical: true,
    }),
    profile: sqlDocumentProfile,
  });
  assert.ok(
    horizScored.score > weakVertical.score,
    'High-relevance horizontal educational video must still outrank low-relevance vertical Short in DOCUMENT_MODE',
  );
});

// ============================================================================
// 8. BILINGUAL HYBRID QUERY GENERATION, MULTI-SIGNAL LANGUAGE GATE & PREFERENCES
// ============================================================================

test('Smart bilingual hybrid query generation adapts strictly to ar, en, and both modes with difficulty & specialization', () => {
  // 1. Arabic-only mode for "System Design" (Software Engineering, BEGINNER)
  const arHybridBeginner = buildHybridArabicShortQueries('System Design', {
    specialization: 'Software Engineering',
    difficulty: 'BEGINNER',
    maxDurationSeconds: 60,
  });
  assert.ok(
    arHybridBeginner.some((q) => q.includes('ما هو System Design') && /#shorts/i.test(q)),
    'Should include "ما هو System Design #shorts" hybrid pattern',
  );
  assert.ok(
    arHybridBeginner.some((q) => q.includes('شرح سيستم ديزاين') && /#shorts/i.test(q)),
    'Should include colloquial Arabic tech term "شرح سيستم ديزاين #shorts"',
  );
  assert.ok(
    arHybridBeginner.some((q) => q.includes('System Design بالعربي') && /#shorts/i.test(q)),
    'Should include "System Design بالعربي #shorts"',
  );
  assert.ok(
    arHybridBeginner.some(
      (q) =>
        (q.includes('أساسيات') || q.includes('للمبتدئين')) &&
        q.includes('System Design') &&
        q.includes('هندسة برمجيات'),
    ),
    'Should combine Arabic beginner modifier, English tech term, and Arabic specialization',
  );

  // Advanced Arabic modifier
  const arHybridAdvanced = buildHybridArabicShortQueries('System Design', {
    specialization: 'Software Engineering',
    difficulty: 'ADVANCED',
  });
  assert.ok(
    arHybridAdvanced.some((q) => q.includes('متقدم') && q.includes('System Design')),
    'ADVANCED difficulty in Arabic mode should include "متقدم"',
  );

  // buildInterestDiscoveryQueries in `ar` mode
  const arPrefs = {
    ...createDefaultUserPreferences('user-ar-tech', 'ar'),
    academicSpecialization: 'Software Engineering',
    selectedInterests: ['System Design', 'Algorithms'],
    contentPreferences: {
      preferredLanguages: ['ar'] as Array<'en' | 'ar'>,
      preferredDifficulty: 'BEGINNER' as const,
      maxDurationSeconds: 60,
    },
  };
  const arQueries = buildInterestDiscoveryQueries(arPrefs, 1, 6, { dailySeed: '2026-12-08' });
  assert.equal(arQueries.length, 6);
  assert.ok(
    arQueries.every((q) => q.language === 'ar' && containsArabicScript(q.query) && /#shorts/i.test(q.query)),
    'Every query in ar-only mode must carry Arabic cues and #shorts',
  );

  // 2. English-only mode
  const enQueries = buildEnglishShortQueries('System Design', {
    specialization: 'Software Engineering',
    difficulty: 'BEGINNER',
    maxDurationSeconds: 60,
  });
  assert.ok(enQueries.length >= 4);
  assert.ok(
    enQueries.every((q) => !containsArabicScript(q) && /#shorts/i.test(q)),
    'English-only queries must contain zero Arabic script and include #shorts',
  );
  assert.ok(
    enQueries.some((q) => /System Design/i.test(q) && /Software Engineering/i.test(q) && /basics|beginners/i.test(q)),
    'English queries must combine topic, specialization, and difficulty',
  );

  const enPrefs = {
    ...createDefaultUserPreferences('user-en-tech', 'en'),
    academicSpecialization: 'Software Engineering',
    selectedInterests: ['System Design'],
    contentPreferences: {
      preferredLanguages: ['en'] as Array<'en' | 'ar'>,
      preferredDifficulty: 'ADVANCED' as const,
      maxDurationSeconds: 90,
    },
  };
  const builtEn = buildInterestDiscoveryQueries(enPrefs, 1, 4, { dailySeed: '2026-12-08' });
  assert.ok(builtEn.every((q) => q.language === 'en' && !containsArabicScript(q.query)));
  assert.ok(builtEn.some((q) => /advanced/i.test(q.query)));

  // 3. Bilingual `both` mode rotates evenly between Arabic hybrid and English queries
  const bothPrefs = {
    ...createDefaultUserPreferences('user-both-tech', 'en'),
    academicSpecialization: 'Software Engineering',
    selectedInterests: ['System Design', 'Data Structures'],
    contentPreferences: {
      preferredLanguages: ['ar', 'en'] as Array<'en' | 'ar'>,
      preferredDifficulty: 'INTERMEDIATE' as const,
      maxDurationSeconds: 90,
    },
  };
  const bothQueries = buildInterestDiscoveryQueries(bothPrefs, 1, 6, { dailySeed: '2026-12-08' });
  const arCount = bothQueries.filter((q) => q.language === 'ar').length;
  const enCount = bothQueries.filter((q) => q.language === 'en').length;
  assert.equal(arCount, 3, 'both mode should produce an even split of Arabic hybrid queries');
  assert.equal(enCount, 3, 'both mode should produce an even split of English queries');
  // Verify alternating order (ar, en, ar, en, ...)
  for (let i = 1; i < bothQueries.length; i++) {
    assert.notEqual(
      bothQueries[i]?.language,
      bothQueries[i - 1]?.language,
      'both mode must rotate evenly between Arabic hybrid and English queries',
    );
  }
});

test('Multi-signal Arabic/English language gate accepts bilingual tech titles with any Arabic signal and hard-rejects mismatches', () => {
  assert.equal(resolveLanguagePreferenceMode(['ar']), 'ar');
  assert.equal(resolveLanguagePreferenceMode(['en']), 'en');
  assert.equal(resolveLanguagePreferenceMode(['ar', 'en']), 'both');

  // Signal 1: Mixed Arabic + English title
  const mixedTitleVideo = makeVideo({
    externalVideoId: 'arSigTitle1',
    title: 'شرح System Design في 60 ثانية #shorts',
    description: 'Quick load balancer overview',
    channelTitle: 'TechBites',
    language: 'en',
    externalUrl: 'https://www.youtube.com/shorts/arSigTitle1',
    isVertical: true,
  });

  // Signal 2: Pure English title, Arabic hashtags/description
  const arabicDescVideo = makeVideo({
    externalVideoId: 'arSigDesc02',
    title: 'Load Balancer vs API Gateway #shorts',
    description: 'مقارنة سريعة للمبرمجين #برمجة #بالعربي #هندسة_برمجيات',
    channelTitle: 'DevQuick',
    language: 'en',
    externalUrl: 'https://www.youtube.com/shorts/arSigDesc02',
    isVertical: true,
  });

  // Signal 3a: Pure English title, Arabic channel name
  const arabicChannelVideo = makeVideo({
    externalVideoId: 'arSigChan03',
    title: 'Docker Containers Explained #shorts',
    description: 'Fast containerization walkthrough',
    channelTitle: 'أكاديمية البرمجة',
    language: 'en',
    externalUrl: 'https://www.youtube.com/shorts/arSigChan03',
    isVertical: true,
  });

  // Signal 3b: Pure English title, whitelisted Arabic educational creator (Latin channel name)
  const whitelistedCreatorVideo = makeVideo({
    externalVideoId: 'arSigWhite4',
    title: 'CSS Grid vs Flexbox in 50 Seconds #shorts',
    description: 'Layout tips for frontend developers',
    channelTitle: 'Elzero Web School',
    language: 'en',
    externalUrl: 'https://www.youtube.com/shorts/arSigWhite4',
    isVertical: true,
  });

  // Signal 4a: Pure English title, defaultAudioLanguage starts with 'ar'
  const arabicAudioMetaVideo = makeVideo({
    externalVideoId: 'arSigAudio5',
    title: 'REST vs GraphQL #shorts',
    description: 'API architecture comparison',
    channelTitle: 'BackendShorts',
    language: 'en',
    defaultAudioLanguage: 'ar-EG',
    externalUrl: 'https://www.youtube.com/shorts/arSigAudio5',
    isVertical: true,
  });

  // Signal 4b: Pure English title, defaultLanguage starts with 'ar'
  const arabicDefaultLangVideo = makeVideo({
    externalVideoId: 'arSigDefLn6',
    title: 'Microservices Caching Tips #shorts',
    description: 'Redis patterns',
    channelTitle: 'CloudQuick',
    language: 'en',
    defaultAudioLanguage: null,
    defaultLanguage: 'ar',
    externalUrl: 'https://www.youtube.com/shorts/arSigDefLn6',
    isVertical: true,
  });

  // Pure English video with ZERO Arabic signals
  const pureEnglishVideo = makeVideo({
    externalVideoId: 'enPureVid07',
    title: 'System Design Load Balancing Explained #shorts',
    description: 'How horizontal scaling works in distributed systems.',
    channelTitle: 'ByteByteGo',
    language: 'en',
    defaultAudioLanguage: 'en-US',
    defaultLanguage: 'en',
    externalUrl: 'https://www.youtube.com/shorts/enPureVid07',
    isVertical: true,
  });

  // In `ar` mode: all 6 Arabic-signaled videos MUST pass; pure English video MUST hard-reject
  for (const validAr of [
    mixedTitleVideo,
    arabicDescVideo,
    arabicChannelVideo,
    whitelistedCreatorVideo,
    arabicAudioMetaVideo,
    arabicDefaultLangVideo,
  ]) {
    assert.equal(
      detectArabicVideoSignals(validAr).isArabic,
      true,
      `Expected Arabic signal for ${validAr.externalVideoId}`,
    );
    assert.equal(passesInterestLanguageGate(validAr, 'ar'), true);
    assert.equal(
      validateCandidateVideo(validAr, { requireVertical: true, languageMode: 'ar' }).valid,
      true,
    );
  }

  assert.equal(passesInterestLanguageGate(pureEnglishVideo, 'ar'), false);
  const arRejected = validateCandidateVideo(pureEnglishVideo, {
    requireVertical: true,
    languageMode: 'ar',
  });
  assert.equal(arRejected.valid, false);
  assert.equal(arRejected.reason, 'LANGUAGE_MISMATCH');

  // In `en` mode: pure English passes; predominantly Arabic title/channel/audio/creator hard-rejects
  assert.equal(passesInterestLanguageGate(pureEnglishVideo, 'en'), true);
  assert.equal(passesInterestLanguageGate(mixedTitleVideo, 'en'), false);
  assert.equal(passesInterestLanguageGate(arabicChannelVideo, 'en'), false);
  assert.equal(passesInterestLanguageGate(whitelistedCreatorVideo, 'en'), false);
  assert.equal(passesInterestLanguageGate(arabicAudioMetaVideo, 'en'), false);

  const enRejected = validateCandidateVideo(mixedTitleVideo, {
    requireVertical: true,
    languageMode: 'en',
  });
  assert.equal(enRejected.valid, false);
  assert.equal(enRejected.reason, 'LANGUAGE_MISMATCH');

  // In `both` mode: both Arabic and English pass
  assert.equal(passesInterestLanguageGate(mixedTitleVideo, 'both'), true);
  assert.equal(passesInterestLanguageGate(pureEnglishVideo, 'both'), true);
});

test('scoreAndRankInterestCandidates enforces strict duration bounds, language gate, and boosts matching difficulty', () => {
  const prefs = {
    ...createDefaultUserPreferences('user-diff-dur', 'en'),
    academicSpecialization: 'Software Engineering',
    selectedInterests: ['System Design'],
    contentPreferences: {
      preferredLanguages: ['en'] as Array<'en' | 'ar'>,
      preferredDifficulty: 'BEGINNER' as const,
      maxDurationSeconds: 60,
    },
  };

  const beginnerShort = makeVideo({
    externalVideoId: 'diffBeg0001',
    title: 'System Design Basics for Beginners #shorts',
    description: 'Intro to load balancers and caching fundamentals for beginners.',
    durationSeconds: 50,
    externalUrl: 'https://www.youtube.com/shorts/diffBeg0001',
    isVertical: true,
    viewCount: 20_000,
  });
  const advancedShort = makeVideo({
    externalVideoId: 'diffAdv0002',
    title: 'Advanced Distributed Consensus Internals #shorts',
    description: 'Deep dive into Paxos optimization architecture for senior engineers.',
    durationSeconds: 50,
    externalUrl: 'https://www.youtube.com/shorts/diffAdv0002',
    isVertical: true,
    viewCount: 20_000,
  });
  const overDurationShort = makeVideo({
    externalVideoId: 'durOver0003',
    title: 'System Design Basics for Beginners #shorts',
    description: 'Exceeds user 60s limit.',
    durationSeconds: 95,
    externalUrl: 'https://www.youtube.com/shorts/durOver0003',
    isVertical: true,
  });
  const wrongLangArabicShort = makeVideo({
    externalVideoId: 'langAr00004',
    title: 'شرح أساسيات System Design للمبتدئين #shorts',
    description: 'شرح بالعربي',
    durationSeconds: 45,
    language: 'ar',
    defaultAudioLanguage: 'ar',
    externalUrl: 'https://www.youtube.com/shorts/langAr00004',
    isVertical: true,
  });

  assert.ok(
    evaluateDifficultyMatchBonus(beginnerShort, 'BEGINNER') >
      evaluateDifficultyMatchBonus(advancedShort, 'BEGINNER'),
    'BEGINNER preference must boost beginner-aligned video over advanced video',
  );
  assert.ok(
    evaluateDifficultyMatchBonus(advancedShort, 'ADVANCED') >
      evaluateDifficultyMatchBonus(beginnerShort, 'ADVANCED'),
    'ADVANCED preference must boost advanced-aligned video over beginner video',
  );

  const ranked = scoreAndRankInterestCandidates({
    candidates: [
      { video: advancedShort, topicHint: 'System Design' },
      { video: beginnerShort, topicHint: 'System Design' },
      { video: overDurationShort, topicHint: 'System Design' },
      { video: wrongLangArabicShort, topicHint: 'System Design' },
    ],
    preferences: prefs,
    behavioralProfile: buildBehavioralProfile([], []),
    nowMs: Date.parse('2026-12-08T00:00:00.000Z'),
  });

  assert.deepEqual(
    ranked.map((r) => r.video.externalVideoId),
    ['diffBeg0001', 'diffAdv0002'],
    'Must reject >60s video and Arabic video in en-only mode, and rank beginner-matching video first',
  );
});


