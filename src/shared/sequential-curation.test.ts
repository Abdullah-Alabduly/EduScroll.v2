import assert from 'node:assert/strict';
import test from 'node:test';
import type { CanonicalVideo } from './contracts.ts';
import {
  assembleSequentialFeed,
  buildQueryCacheKey,
  buildSubTopicCacheKey,
  buildTargetedSubTopicQueries,
  calculateRelevanceScore,
  compareScoredVideosDeterministic,
  computeNormalizedConceptKey,
  deduplicateSubTopicsContextAware,
  deduplicateVideoCandidates,
  DEFAULT_SEQUENTIAL_CONFIG,
  DISCOVERY_CACHE_VERSION,
  evaluateHardGates,
  normalizeSubTopicSearchQueries,
  normalizeSubTopicUnit,
  passesDurationGate,
  passesLanguageGate,
  rankSubTopicCandidates,
  resolveSubTopicDisplayState,
  resolveTargetedFallbackCacheKeys,
  safeParseJsonPayload,
  sanitizeSearchQuery,
  segmentDocumentPages,
  segmentTextIntoPages,
  validateAndNormalizeSequentialBatch,
  VERTICAL_SHORTS_PRIORITY_BONUS,
  type PageUnit,
  type SubTopicUnit,
  type VideoCandidateForScoring,
} from './sequential-curation.ts';

function makeVideo(overrides: Partial<CanonicalVideo> = {}): CanonicalVideo {
  const videoId = overrides.externalVideoId ?? 'dQw4w9WgXcQ';
  return {
    id: 'vid-1',
    provider: 'YOUTUBE',
    externalVideoId: videoId,
    title: 'Binary Search Explained in 100 Seconds',
    description:
      'Learn how binary search achieves O(log n) logarithmic time complexity by halving a sorted array each step.',
    channelId: 'ch-fireship',
    channelTitle: 'Fireship',
    thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    durationSeconds: 105,
    language: 'en',
    publishedAt: '2025-06-01T00:00:00.000Z',
    viewCount: 500_000,
    likeCount: 28_000,
    embeddable: true,
    externalUrl: `https://www.youtube.com/watch?v=${videoId}`,
    cachedAt: '2026-11-30T00:00:00.000Z',
    ...overrides,
  };
}

const sampleSubTopic: SubTopicUnit = {
  unitId: 'p1_u1',
  pageNumber: 1,
  orderIndex: 1,
  title: 'Binary Search Complexity',
  conceptSummary:
    'Binary search divides a sorted array in half at every step, achieving O(log n) logarithmic time complexity.',
  keywordsPrimary: ['Binary Search', 'Sorted Array', 'Logarithmic Time'],
  keywordsEnglish: ['Binary Search', 'Sorted Array', 'O(log n)'],
  searchQueries: {
    en: ['Binary Search O(log n) in 100 seconds', 'Binary Search sorted array explained simply #shorts'],
    ar: ['خوارزمية البحث الثنائي شرح قصير', 'Binary Search في دقيقة #shorts'],
  },
};

test('segmentTextIntoPages preserves explicit PDF pages and segments long articles into sequential pages', () => {
  const explicit = segmentTextIntoPages('ignored', [
    'Page one introduces binary search and sorted array preconditions in detail.',
    '   ',
    'Page three covers logarithmic time complexity and recursive midpoint splits.',
  ]);
  assert.equal(explicit.length, 2);
  assert.equal(explicit[0]?.pageNumber, 1);
  assert.equal(explicit[1]?.pageNumber, 3);

  const longText = [
    'Paragraph 1. '.repeat(90),
    'Paragraph 2. '.repeat(90),
    'Paragraph 3. '.repeat(90),
  ].join('\n\n');
  const segmented = segmentTextIntoPages(longText, null, 1200, 10);
  assert.ok(segmented.length >= 2);
  assert.equal(segmented[0]?.pageNumber, 1);
  assert.equal(segmented[1]?.pageNumber, 2);
});

test('Hard Gates enforce strict duration <= 180s and language verification immediately', () => {
  assert.equal(passesDurationGate(180, 180), true);
  assert.equal(passesDurationGate(181, 180), false);
  assert.equal(passesDurationGate(0, 180), false);
  assert.equal(passesDurationGate(Number.NaN, 180), false);

  const enVideo = makeVideo({
    title: 'Binary Search Explained Simply',
    description: 'Sorted array O(log n) tutorial',
    language: 'en',
  });
  const arVideo = makeVideo({
    externalVideoId: 'ArVid123456',
    title: 'شرح خوارزمية البحث الثنائي في دقيقة',
    description: 'شرح قصير لمفهوم البحث الثنائي في المصفوفة المرتبة Binary Search',
    language: 'ar',
  });

  assert.equal(passesLanguageGate(enVideo, 'en', 'en-US'), true);
  assert.equal(passesLanguageGate(enVideo, 'ar', 'en-US'), false);
  assert.equal(passesLanguageGate(arVideo, 'ar', 'ar'), true);
  assert.equal(passesLanguageGate(arVideo, 'en', 'ar'), false);

  const overDuration = evaluateHardGates(
    { video: makeVideo({ durationSeconds: 210 }) },
    'en',
    180,
  );
  assert.equal(overDuration.passed, false);
  assert.equal(overDuration.reason, 'DURATION_INVALID_OR_EXCEEDED');

  const langMismatch = evaluateHardGates(
    { video: enVideo, defaultAudioLanguage: 'en' },
    'ar',
    180,
  );
  assert.equal(langMismatch.passed, false);
  assert.equal(langMismatch.reason, 'LANGUAGE_MISMATCH');
});

test('100-point rubric scores focused educational micro-lecture >= 80 and rejects superficial/off-topic clips', () => {
  const strongCandidate: VideoCandidateForScoring = {
    video: makeVideo({
      title: 'Binary Search in a Sorted Array — O(log n) Explained in 100 Seconds',
      description:
        'Binary search halves a sorted array each iteration to reach O(log n) logarithmic time complexity.',
      channelTitle: 'Fireship',
      durationSeconds: 105,
      viewCount: 400_000,
    }),
    likeCount: 25_000,
  };

  const strong = calculateRelevanceScore(sampleSubTopic, strongCandidate, 180);
  assert.ok(strong.totalScore >= 80, `Expected >= 80, got ${strong.totalScore}`);
  assert.equal(strong.breakdown.shortFormPacing, 100);
  assert.ok(strong.breakdown.authorityClarity >= 90);

  // Ultra-short (< 20s) clip gets heavily penalized on pacing
  const ultraShort = calculateRelevanceScore(
    sampleSubTopic,
    {
      ...strongCandidate,
      video: makeVideo({ ...strongCandidate.video, durationSeconds: 12 }),
    },
    180,
  );
  assert.ok(ultraShort.breakdown.shortFormPacing <= 35);
  assert.ok(ultraShort.totalScore < strong.totalScore);

  // Off-topic / passing-mention video scores well below 80%
  const offTopic = calculateRelevanceScore(
    sampleSubTopic,
    {
      video: makeVideo({
        externalVideoId: 'OffTopic123',
        title: 'Day in the Life of a College Student Vlog',
        description: 'Morning coffee, gym, and a brief mention of binary search before dinner.',
        channelTitle: 'RandomVlogger',
        durationSeconds: 150,
        viewCount: 5000,
      }),
      likeCount: 30,
    },
    180,
  );
  assert.ok(offTopic.totalScore < 80, `Expected off-topic < 80, got ${offTopic.totalScore}`);
});

test('assembleSequentialFeed preserves (pageNumber ASC, orderIndex ASC), attaches multi-lang videos, and inserts Smart Concept Cards instead of weak videos', () => {
  const sub2: SubTopicUnit = {
    unitId: 'p2_u1',
    pageNumber: 2,
    orderIndex: 1,
    title: 'Red-Black Tree Double-Black Rotations',
    conceptSummary:
      'Deleting a black node in a red-black tree causes a double-black violation resolved via sibling recoloring and rotations.',
    keywordsPrimary: ['Red-Black Tree', 'Double-Black'],
    keywordsEnglish: ['Red-Black Tree', 'Double-Black Deletion'],
    searchQueries: {
      en: ['Red-Black Tree double-black deletion explained simply #shorts'],
      ar: ['حذف عقدة في شجرة أحمر أسود شرح قصير'],
    },
  };

  const pages: PageUnit[] = [
    { pageNumber: 2, mainTopics: ['Balanced Trees'], subTopics: [sub2] },
    { pageNumber: 1, mainTopics: ['Searching'], subTopics: [sampleSubTopic] },
  ];

  const arStrong: VideoCandidateForScoring = {
    video: makeVideo({
      id: 'vid-ar-1',
      externalVideoId: 'ArStrong123',
      title: 'شرح البحث الثنائي Binary Search في المصفوفة المرتبة Sorted Array في دقيقة',
      description:
        'شرح قصير لمفهوم Binary Search وتقسيم Sorted Array لتحقيق O(log n) logarithmic time.',
      channelTitle: 'Elzero Web School',
      language: 'ar',
      durationSeconds: 95,
      viewCount: 120_000,
    }),
    likeCount: 8_000,
    defaultAudioLanguage: 'ar',
  };

  const enStrong: VideoCandidateForScoring = {
    video: makeVideo({
      id: 'vid-en-1',
      externalVideoId: 'EnStrong123',
      title: 'Binary Search in a Sorted Array — O(log n) Explained',
      description: 'Binary search divides a sorted array in half to achieve O(log n) logarithmic time complexity.',
      channelTitle: 'Fireship',
      language: 'en',
      durationSeconds: 110,
      viewCount: 500_000,
    }),
    likeCount: 30_000,
    defaultAudioLanguage: 'en',
  };

  const weakForSub2: VideoCandidateForScoring = {
    video: makeVideo({
      id: 'vid-weak',
      externalVideoId: 'WeakVid1234',
      title: 'General Coding Tips and Study Music',
      description: 'Relaxing study beats for computer science students.',
      channelTitle: 'LoFiStudy',
      language: 'en',
      durationSeconds: 150,
      viewCount: 1000,
    }),
    likeCount: 10,
    defaultAudioLanguage: 'en',
  };

  const plan = assembleSequentialFeed({
    pages,
    config: DEFAULT_SEQUENTIAL_CONFIG, // ['ar', 'en'], maxDuration 180, minAccuracy 80
    candidatesByUnitAndLang: {
      p1_u1: { ar: [arStrong], en: [enStrong] },
      p2_u1: { ar: [], en: [weakForSub2] },
    },
  });

  // Strict sequential order: Page 1 first, then Page 2
  assert.equal(plan.items.length, 2);
  assert.equal(plan.items[0]?.pageNumber, 1);
  assert.equal(plan.items[1]?.pageNumber, 2);

  // Page 1 sub-topic matched BOTH Arabic and English >= 80%
  assert.equal(plan.items[0]?.kind, 'VIDEO_REEL');
  if (plan.items[0]?.kind === 'VIDEO_REEL') {
    assert.ok(plan.items[0].matchedVideosByLang.ar);
    assert.ok(plan.items[0].matchedVideosByLang.en);
    assert.ok(plan.items[0].matchedVideosByLang.ar.accuracyScore >= 80);
    assert.ok(plan.items[0].matchedVideosByLang.en.accuracyScore >= 80);
  }

  // Page 2 sub-topic had NO candidate >= 80% -> Smart Concept Fallback Card (zero weak-video padding!)
  assert.equal(plan.items[1]?.kind, 'CONCEPT_FALLBACK_CARD');
  if (plan.items[1]?.kind === 'CONCEPT_FALLBACK_CARD') {
    assert.equal(plan.items[1].unitId, 'p2_u1');
    assert.equal(plan.items[1].attemptedMaxDurationSeconds, 180);
  }
});

// ============================================================================
// Wave 1 Unit Tests — Segmentation, Schema Validation, Normalization, Queries
// ============================================================================

test('segmentDocumentPages preserves exact 1-based page numbers across blank, unreadable, and short pages', () => {
  const result = segmentDocumentPages(
    'fallback ignored',
    [
      'Page one introduces binary search and sorted array preconditions thoroughly.',
      '   ',
      '', // unreadable page marked via initialDiagnostics
      'Fig. 1',
      'Page five explains hash table collision handling using chaining and open addressing.',
    ],
    {
      initialDiagnostics: [
        {
          pageNumber: 3,
          status: 'UNREADABLE',
          charCount: 0,
          subTopicCount: 0,
          reason: 'PAGE_READ_ERROR',
        },
      ],
    },
  );

  assert.equal(result.totalInputPages, 5);
  assert.deepEqual(
    result.pages.map((p) => p.pageNumber),
    [1, 5],
  );
  const byPage = new Map(result.diagnostics.map((d) => [d.pageNumber, d]));
  assert.equal(byPage.get(2)?.status, 'EMPTY');
  assert.equal(byPage.get(3)?.status, 'UNREADABLE');
  assert.equal(byPage.get(4)?.status, 'NO_EDUCATIONAL_CONTENT');
  assert.equal(byPage.get(4)?.reason, 'INSUFFICIENT_PAGE_TEXT');
});

test('segmentDocumentPages splits long single-paragraph articles on sentence boundaries and tracks truncation', () => {
  const longSingleParagraph = Array.from(
    { length: 45 },
    (_, i) => `Sentence ${i + 1} explains an important cellular respiration step in mitochondria.`,
  ).join(' ');

  const segmented = segmentDocumentPages(longSingleParagraph, null, {
    targetCharsPerPage: 600,
    maxPages: 3,
  });

  assert.equal(segmented.pages.length, 3);
  assert.ok(segmented.totalInputPages > 3);
  assert.equal(segmented.truncatedPageCount, segmented.totalInputPages - 3);
  assert.deepEqual(
    segmented.pages.map((p) => p.pageNumber),
    [1, 2, 3],
  );
});

test('normalizeSubTopicUnit rejects missing or placeholder fields without fabricating misleading content', () => {
  const missingSummary = normalizeSubTopicUnit(
    { title: 'Binary Search', conceptSummary: '' },
    1,
    1,
    ['en'],
  );
  assert.equal(missingSummary, null);

  const placeholderTitle = normalizeSubTopicUnit(
    {
      title: 'Page 1',
      conceptSummary: 'This summary is long enough but the title is a generic placeholder.',
    },
    1,
    1,
    ['en'],
  );
  assert.equal(placeholderTitle, null);

  const valid = normalizeSubTopicUnit(
    {
      title: 'البحث الثنائي',
      conceptSummary:
        'تقسم خوارزمية البحث الثنائي المصفوفة المرتبة إلى نصفين في كل خطوة لتقليص نطاق البحث لوغاريتمياً.',
      keywordsPrimary: ['البحث الثنائي', 'مصفوفة مرتبة'],
      keywordsEnglish: ['Binary Search', 'Sorted Array'],
      searchQueries: {
        ar: ['شرح البحث الثنائي Binary Search في دقيقة'],
        en: ['Binary Search explained simply #shorts'],
      },
    },
    2,
    1,
    ['ar'],
  );

  assert.ok(valid);
  assert.equal(valid.unitId, 'p2_u1');
  assert.deepEqual(Object.keys(valid.searchQueries), ['ar']);
  assert.ok(valid.searchQueries.ar!.length >= 2);
  assert.ok(valid.keywordsEnglish.includes('Binary Search'));
});

test('deduplicateSubTopicsContextAware removes true duplicates while preserving distinct contextual explanations', () => {
  const defPage1: SubTopicUnit = {
    ...sampleSubTopic,
    unitId: 'p1_u1',
    pageNumber: 1,
    orderIndex: 1,
    title: 'Binary Search',
    conceptSummary:
      'Binary search repeatedly halves a sorted array by comparing the target against the midpoint element.',
  };
  const duplicatePage2: SubTopicUnit = {
    ...sampleSubTopic,
    unitId: 'p2_u1',
    pageNumber: 2,
    orderIndex: 1,
    title: 'Binary Search',
    conceptSummary:
      'Binary search halves a sorted array repeatedly by comparing the target to the midpoint element.',
  };
  const distinctContextPage4: SubTopicUnit = {
    ...sampleSubTopic,
    unitId: 'p4_u1',
    pageNumber: 4,
    orderIndex: 1,
    title: 'Binary Search',
    conceptSummary:
      'Recursive versus iterative implementation trade-offs: stack frame memory overhead O(log n) compared to O(1) auxiliary space.',
  };

  const deduped = deduplicateSubTopicsContextAware([
    defPage1,
    duplicatePage2,
    distinctContextPage4,
  ]);

  assert.equal(deduped.length, 2);
  assert.equal(deduped[0]?.pageNumber, 1);
  assert.equal(deduped[1]?.pageNumber, 4);
});

test('validateAndNormalizeSequentialBatch parses fenced JSON, rejects malformed AI output, and distinguishes empty non-educational pages', () => {
  // 1. Markdown-fenced JSON parsing
  const fenced = safeParseJsonPayload('```json\n{"pages":[]}\n```');
  assert.equal(fenced.ok, true);

  // 2. Malformed JSON never throws
  const broken = validateAndNormalizeSequentialBatch(
    '{not valid json',
    [{ pageNumber: 1, text: 'Some educational page text for testing.' }],
    ['en'],
  );
  assert.equal(broken.ok, false);
  assert.equal(broken.errorCode, 'INVALID_JSON');
  assert.equal(broken.pageDiagnostics[0]?.status, 'EXTRACTION_FAILED');

  // 3. Missing required root `pages` fails Zod schema validation
  const wrongSchema = validateAndNormalizeSequentialBatch(
    JSON.stringify({ summary: 'Only a summary' }),
    [{ pageNumber: 1, text: 'Some educational page text for testing.' }],
    ['en'],
  );
  assert.equal(wrongSchema.ok, false);
  assert.equal(wrongSchema.errorCode, 'SCHEMA_VALIDATION_FAILED');

  // 4. Legitimate non-educational page (subTopics: []) vs valid educational page
  const mixedValid = validateAndNormalizeSequentialBatch(
    JSON.stringify({
      summary: 'Covers mitosis overview after a title cover page.',
      difficulty: 'BEGINNER',
      pages: [
        { pageNumber: 1, mainTopics: [], subTopics: [] },
        {
          pageNumber: 2,
          mainTopics: ['Cell Division'],
          subTopics: [
            { title: '', conceptSummary: '' }, // malformed entry -> dropped without fabricating!
            {
              title: 'Mitosis Phases',
              conceptSummary:
                'Mitosis divides a eukaryotic nucleus into two identical nuclei through prophase, metaphase, anaphase, and telophase.',
              keywordsPrimary: ['Mitosis', 'Prophase', 'Metaphase'],
              keywordsEnglish: ['Mitosis', 'Cell Division'],
              searchQueries: {
                en: ['Mitosis phases explained simply #shorts', 'Mitosis in 100 seconds'],
              },
            },
          ],
        },
      ],
    }),
    [
      { pageNumber: 1, text: 'Course Title: Biology 101 — Fall Semester Cover Slide' },
      { pageNumber: 2, text: 'Mitosis consists of prophase, metaphase, anaphase, and telophase.' },
    ],
    ['en'],
  );

  assert.equal(mixedValid.ok, true);
  assert.equal(mixedValid.pages.length, 1);
  assert.equal(mixedValid.pages[0]?.pageNumber, 2);
  assert.equal(mixedValid.pages[0]?.subTopics.length, 1);
  assert.equal(mixedValid.pages[0]?.subTopics[0]?.unitId, 'p2_u1');
  const diagByPage = new Map(mixedValid.pageDiagnostics.map((d) => [d.pageNumber, d]));
  assert.equal(diagByPage.get(1)?.status, 'NO_EDUCATIONAL_CONTENT');
  assert.equal(diagByPage.get(2)?.status, 'EXTRACTED');

  // 5. All subTopics malformed on all pages -> batch fails validation (distinguishable from NO_EDUCATIONAL_CONTENT!)
  const allMalformed = validateAndNormalizeSequentialBatch(
    JSON.stringify({
      summary: 'Bad output',
      difficulty: 'BEGINNER',
      pages: [
        {
          pageNumber: 1,
          mainTopics: ['Topic'],
          subTopics: [{ title: 'Untitled', conceptSummary: 'short' }],
        },
      ],
    }),
    [{ pageNumber: 1, text: 'Detailed educational content about thermodynamics.' }],
    ['en'],
  );
  assert.equal(allMalformed.ok, false);
  assert.equal(allMalformed.errorCode, 'MALFORMED_SUBTOPICS');
});

test('search query normalization enforces conciseness, respects targetLanguages, and preserves English technical terminology', () => {
  // Rejects wrong-language leakage
  assert.equal(sanitizeSearchQuery('شرح البناء الضوئي في دقيقة', 'en'), null);
  assert.equal(sanitizeSearchQuery('Photosynthesis explained simply #shorts', 'ar'), null);
  // Accepts Arabic query with embedded English technical term
  assert.equal(
    sanitizeSearchQuery('  "البناء الضوئي Photosynthesis شرح قصير"  ', 'ar'),
    'البناء الضوئي Photosynthesis شرح قصير',
  );

  const normalized = normalizeSubTopicSearchQueries(
    {
      title: 'البناء الضوئي',
      keywordsPrimary: ['البناء الضوئي', 'الكلوروفيل'],
      keywordsEnglish: ['Photosynthesis', 'Chlorophyll'],
    },
    {
      ar: [
        'شرح عملية البناء الضوئي في النباتات الخضراء بالتفصيل الكامل مع كل المعادلات الكيميائية والضوئية الطويلة جداً في دقيقة واحدة #shorts',
        'Pure English query that should be rejected from ar',
      ],
      en: [
        'شرح عربي خاطئ داخل الإنجليزية',
        'How plants make food with sunlight quickly',
      ],
    },
    ['ar', 'en'],
  );

  assert.deepEqual(Object.keys(normalized).sort(), ['ar', 'en']);
  for (const q of [...normalized.ar!, ...normalized.en!]) {
    assert.ok(q.length <= 72, `Query exceeded 72 chars: "${q}" (${q.length})`);
    assert.ok(q.split(/\s+/).length <= 9, `Query exceeded 9 words: "${q}"`);
  }
  assert.ok(
    normalized.en!.some((q) => q.toLowerCase().includes('photosynthesis')),
    'English technical term must be preserved in EN queries',
  );
  assert.ok(
    normalized.ar!.some((q) => q.toLowerCase().includes('photosynthesis')),
    'English technical term should be preserved in AR queries for YouTube metadata precision',
  );

  // buildTargetedSubTopicQueries respects single requested language
  const enOnly = buildTargetedSubTopicQueries(
    {
      ...sampleSubTopic,
      searchQueries: {},
    },
    'en',
  );
  assert.ok(enOnly.length >= 2 && enOnly.length <= 3);
  assert.ok(enOnly.every((q) => q.length <= 72));
});

// ============================================================================
// Wave 2 Unit Tests — Cache Keys, Mandatory Hard Gates, Relevance Scoring & Ranking
// ============================================================================

test('Wave 2: normalized concept keys and versioned cache keys isolate language, duration, and strategy cleanly', () => {
  const keyA = computeNormalizedConceptKey({
    title: '  البحث الثنائي! ',
    keywordsPrimary: ['البحث الثنائي', 'مصفوفة مرتبة'],
    keywordsEnglish: ['Binary Search', 'Sorted Array'],
  });
  const keyB = computeNormalizedConceptKey({
    title: 'البحث الثنائى', // variant yaa/normalization
    keywordsPrimary: ['مصفوفة مرتبة'],
    keywordsEnglish: ['sorted array', 'binary search'], // different order & casing
  });
  assert.equal(keyA, keyB, 'Equivalent concepts with different casing/order/diacritics must share a concept key');

  const subKeyEn180 = buildSubTopicCacheKey({
    conceptKey: keyA,
    language: 'en',
    maxDurationSeconds: 180,
  });
  const subKeyAr180 = buildSubTopicCacheKey({
    conceptKey: keyA,
    language: 'ar',
    maxDurationSeconds: 180,
  });
  const subKeyEn300 = buildSubTopicCacheKey({
    conceptKey: keyA,
    language: 'en',
    maxDurationSeconds: 300,
  });
  const subKeyV3 = buildSubTopicCacheKey({
    conceptKey: keyA,
    language: 'en',
    maxDurationSeconds: 180,
    strategyVersion: 'v3',
  });

  assert.ok(subKeyEn180.includes(DISCOVERY_CACHE_VERSION));
  assert.notEqual(subKeyEn180, subKeyAr180, 'Cache key must differentiate languages');
  assert.notEqual(subKeyEn180, subKeyEn300, 'Cache key must differentiate max duration');
  assert.notEqual(subKeyEn180, subKeyV3, 'Cache key must differentiate strategy/ranking version');

  const qKey1 = buildQueryCacheKey({
    query: '  Binary   Search #shorts ',
    language: 'en',
    shortDurationOnly: true,
    maxDurationSeconds: 180,
  });
  const qKey2 = buildQueryCacheKey({
    query: 'binary search #shorts',
    language: 'en',
    shortDurationOnly: true,
    maxDurationSeconds: 180,
  });
  const qKeyPage2 = buildQueryCacheKey({
    query: 'binary search #shorts',
    language: 'en',
    shortDurationOnly: true,
    maxDurationSeconds: 180,
    pageToken: 'NEXT_PAGE_TOKEN',
  });

  assert.equal(qKey1, qKey2, 'Normalized query cache keys should collapse whitespace and casing');
  assert.notEqual(qKey1, qKeyPage2, 'Query cache key must distinguish pagination tokens');
});

test('Wave 2: evaluateHardGates enforces all mandatory video validation gates', () => {
  const validCandidate: VideoCandidateForScoring = {
    video: makeVideo(),
    likeCount: 28_000,
    defaultAudioLanguage: 'en',
    privacyStatus: 'public',
    uploadStatus: 'processed',
    liveBroadcastContent: 'none',
  };
  assert.equal(evaluateHardGates(validCandidate, 'en', 180).passed, true);

  // 1. Invalid video ID
  assert.deepEqual(
    evaluateHardGates({ video: makeVideo({ externalVideoId: 'bad-id' }) }, 'en', 180),
    { passed: false, reason: 'INVALID_VIDEO_ID' },
  );

  // 2. Mismatched or non-YouTube URL
  assert.deepEqual(
    evaluateHardGates(
      { video: makeVideo({ externalUrl: 'https://www.youtube.com/watch?v=AAAAAAAAAAA' }) },
      'en',
      180,
    ),
    { passed: false, reason: 'INVALID_URL' },
  );
  assert.deepEqual(
    evaluateHardGates(
      { video: makeVideo({ externalUrl: 'https://evil.example.com/watch?v=dQw4w9WgXcQ' }) },
      'en',
      180,
    ),
    { passed: false, reason: 'INVALID_URL' },
  );

  // 3. Missing title or channel metadata
  assert.deepEqual(
    evaluateHardGates({ video: makeVideo({ title: '  ' }) }, 'en', 180),
    { passed: false, reason: 'INVALID_METADATA' },
  );
  assert.deepEqual(
    evaluateHardGates({ video: makeVideo({ channelTitle: '' }) }, 'en', 180),
    { passed: false, reason: 'INVALID_METADATA' },
  );

  // 4. Unavailable / private / deleted / live broadcast
  assert.deepEqual(
    evaluateHardGates({ ...validCandidate, isUnavailable: true }, 'en', 180),
    { passed: false, reason: 'UNAVAILABLE_OR_PRIVATE' },
  );
  assert.deepEqual(
    evaluateHardGates({ ...validCandidate, privacyStatus: 'private' }, 'en', 180),
    { passed: false, reason: 'UNAVAILABLE_OR_PRIVATE' },
  );
  assert.deepEqual(
    evaluateHardGates({ ...validCandidate, uploadStatus: 'deleted' }, 'en', 180),
    { passed: false, reason: 'UNAVAILABLE_OR_PRIVATE' },
  );
  assert.deepEqual(
    evaluateHardGates({ ...validCandidate, liveBroadcastContent: 'live' }, 'en', 180),
    { passed: false, reason: 'UNAVAILABLE_OR_PRIVATE' },
  );
  assert.deepEqual(
    evaluateHardGates({ video: makeVideo({ title: 'Private video' }) }, 'en', 180),
    { passed: false, reason: 'UNAVAILABLE_OR_PRIVATE' },
  );

  // 5. Not embeddable
  assert.deepEqual(
    evaluateHardGates({ video: makeVideo({ embeddable: false }) }, 'en', 180),
    { passed: false, reason: 'NOT_EMBEDDABLE' },
  );

  // 6. Duration overflow / invalid
  assert.deepEqual(
    evaluateHardGates({ video: makeVideo({ durationSeconds: 181 }) }, 'en', 180),
    { passed: false, reason: 'DURATION_INVALID_OR_EXCEEDED' },
  );
  assert.deepEqual(
    evaluateHardGates({ video: makeVideo({ durationSeconds: Number.NaN }) }, 'en', 180),
    { passed: false, reason: 'DURATION_INVALID_OR_EXCEEDED' },
  );

  // 7. Language mismatch
  assert.deepEqual(
    evaluateHardGates({ video: makeVideo({ language: 'en' }), defaultAudioLanguage: 'en' }, 'ar', 180),
    { passed: false, reason: 'LANGUAGE_MISMATCH' },
  );

  // 8. Duplicate video ID
  const seen = new Set<string>(['dQw4w9WgXcQ']);
  assert.deepEqual(
    evaluateHardGates(validCandidate, 'en', 180, { seenVideoIds: seen }),
    { passed: false, reason: 'DUPLICATE_VIDEO' },
  );
});

test('Wave 2: calculateRelevanceScore uses 45/25/15/15 weights, avoids unjustified missing-metadata points, caps popularity, penalizes broad compilations, and bounds AI hints', () => {
  // 1. Exact formula verification & 0..100 normalization
  const focusedCand: VideoCandidateForScoring = {
    video: makeVideo({
      externalVideoId: 'FocusedVid1',
      externalUrl: 'https://www.youtube.com/watch?v=FocusedVid1',
      title: 'Binary Search in Sorted Array — O(log n) Explained Simply',
      description:
        'Binary search halves the search interval in a sorted array each step to achieve O(log n) logarithmic time complexity.',
      channelTitle: 'CS Micro Lessons',
      viewCount: 15_000,
      likeCount: 800,
      durationSeconds: 115,
    }),
    likeCount: 800,
  };
  const focusedScore = calculateRelevanceScore(sampleSubTopic, focusedCand, 180);
  const expectedWeighted = Math.round(
    focusedScore.breakdown.semanticAlignment * 0.45 +
      focusedScore.breakdown.keywordCoverage * 0.25 +
      focusedScore.breakdown.authorityClarity * 0.15 +
      focusedScore.breakdown.shortFormPacing * 0.15,
  );
  assert.equal(focusedScore.relevanceScore, expectedWeighted);
  assert.equal(focusedScore.totalScore, focusedScore.relevanceScore);
  assert.ok(focusedScore.relevanceScore >= 80 && focusedScore.relevanceScore <= 100);

  // 2. Missing channel/stats metadata must NOT earn unjustified high authority points
  const sparseMetaCand: VideoCandidateForScoring = {
    video: makeVideo({
      externalVideoId: 'SparseMeta1',
      externalUrl: 'https://www.youtube.com/watch?v=SparseMeta1',
      title: 'Binary Search O(log n)',
      description: '',
      channelTitle: 'Unknown',
      viewCount: 0,
      likeCount: 0,
      durationSeconds: 95,
    }),
  };
  const sparseScore = calculateRelevanceScore(sampleSubTopic, sparseMetaCand, 180);
  assert.ok(
    sparseScore.breakdown.authorityClarity <= 25,
    `Missing metadata should receive conservative authority score, got ${sparseScore.breakdown.authorityClarity}`,
  );

  // 3. Popularity cap: viral loosely-related video must NOT outscore a focused smaller-channel explanation
  const viralLooseCand: VideoCandidateForScoring = {
    video: makeVideo({
      externalVideoId: 'ViralLoose1',
      externalUrl: 'https://www.youtube.com/watch?v=ViralLoose1',
      title: 'Top 10 Coding Tips Every Programmer Needs',
      description: 'Includes a brief mention of binary search and interview prep.',
      channelTitle: 'Mega Tech Channel',
      viewCount: 8_000_000,
      likeCount: 450_000,
      durationSeconds: 120,
    }),
    likeCount: 450_000,
  };
  const viralScore = calculateRelevanceScore(sampleSubTopic, viralLooseCand, 180);
  assert.ok(
    focusedScore.relevanceScore > viralScore.relevanceScore + 20,
    `Focused small-channel video (${focusedScore.relevanceScore}) must beat viral loose video (${viralScore.relevanceScore})`,
  );

  // 4. Broad-video/compilation penalty vs focused concept video
  const broadCourseCand: VideoCandidateForScoring = {
    video: makeVideo({
      externalVideoId: 'BroadCours1',
      externalUrl: 'https://www.youtube.com/watch?v=BroadCours1',
      title: 'Complete Computer Science Full Course — Binary Search & All Algorithms',
      description:
        'Full course covering binary search, sorted array, trees, graphs, dynamic programming, and systems.',
      channelTitle: 'CS Micro Lessons',
      viewCount: 15_000,
      likeCount: 800,
      durationSeconds: 115,
    }),
    likeCount: 800,
  };
  const broadScore = calculateRelevanceScore(sampleSubTopic, broadCourseCand, 180);
  assert.ok(
    focusedScore.breakdown.semanticAlignment > broadScore.breakdown.semanticAlignment,
    `Focused semantic (${focusedScore.breakdown.semanticAlignment}) must exceed broad course (${broadScore.breakdown.semanticAlignment})`,
  );

  // 5. Evidence-bounded AI hint: semanticAlignmentHint=100 on an off-topic video must stay capped
  const offTopicWithHighAiHint: VideoCandidateForScoring = {
    video: makeVideo({
      externalVideoId: 'OffTopicAi1',
      externalUrl: 'https://www.youtube.com/watch?v=OffTopicAi1',
      title: 'Best Pasta Carbonara Recipe in 2 Minutes',
      description: 'Cooking creamy Italian pasta quickly at home.',
      channelTitle: 'Chef Quick',
      viewCount: 1_000_000,
      likeCount: 90_000,
      durationSeconds: 120,
    }),
    likeCount: 90_000,
    semanticAlignmentHint: 100,
  };
  const cappedScore = calculateRelevanceScore(sampleSubTopic, offTopicWithHighAiHint, 180);
  assert.ok(
    cappedScore.breakdown.semanticAlignment <= 52,
    `AI hint without lexical title evidence must be capped <= 52, got ${cappedScore.breakdown.semanticAlignment}`,
  );
  assert.ok(
    cappedScore.relevanceScore < 65,
    `Off-topic video with forged AI hint=100 must remain well below 80 threshold, got ${cappedScore.relevanceScore}`,
  );
});

test('Wave 2: rankSubTopicCandidates and assembleSequentialFeed are deterministic, break ties cleanly, and deduplicate within and across units', () => {
  // Two identical-scoring candidates differing only in externalVideoId to verify deterministic tie-breaking
  const tieA: VideoCandidateForScoring = {
    video: makeVideo({
      id: 'v-tie-b',
      externalVideoId: 'BBBBBBBBBBB',
      externalUrl: 'https://www.youtube.com/watch?v=BBBBBBBBBBB',
      title: 'Binary Search in Sorted Array O(log n)',
      description: 'Halving a sorted array achieves logarithmic O(log n) time complexity.',
      channelTitle: 'Fireship',
      durationSeconds: 110,
      viewCount: 200_000,
      likeCount: 12_000,
    }),
    likeCount: 12_000,
  };
  const tieB: VideoCandidateForScoring = {
    video: makeVideo({
      id: 'v-tie-a',
      externalVideoId: 'AAAAAAAAAAA',
      externalUrl: 'https://www.youtube.com/watch?v=AAAAAAAAAAA',
      title: 'Binary Search in Sorted Array O(log n)',
      description: 'Halving a sorted array achieves logarithmic O(log n) time complexity.',
      channelTitle: 'Fireship',
      durationSeconds: 110,
      viewCount: 200_000,
      likeCount: 12_000,
    }),
    likeCount: 12_000,
  };
  const duplicateOfA: VideoCandidateForScoring = {
    video: makeVideo({
      id: 'v-dup',
      externalVideoId: 'BBBBBBBBBBB',
      externalUrl: 'https://www.youtube.com/watch?v=BBBBBBBBBBB',
      title: 'Binary Search in Sorted Array O(log n)',
      description: 'Halving a sorted array achieves logarithmic O(log n) time complexity.',
      channelTitle: 'Fireship',
      durationSeconds: 110,
    }),
  };

  assert.equal(deduplicateVideoCandidates([tieA, duplicateOfA, tieB]).length, 2);

  const rankedOrder1 = rankSubTopicCandidates({
    subTopic: sampleSubTopic,
    candidates: [tieA, duplicateOfA, tieB],
    language: 'en',
    maxDurationSeconds: 180,
    minRelevanceThreshold: 80,
  });
  const rankedOrder2 = rankSubTopicCandidates({
    subTopic: sampleSubTopic,
    candidates: [tieB, tieA],
    language: 'en',
    maxDurationSeconds: 180,
    minRelevanceThreshold: 80,
  });

  assert.equal(rankedOrder1.length, 2);
  assert.deepEqual(
    rankedOrder1.map((r) => r.video.externalVideoId),
    ['AAAAAAAAAAA', 'BBBBBBBBBBB'],
    'Tie-breaker must deterministically order AAAAAAAAAAA before BBBBBBBBBBB',
  );
  assert.deepEqual(
    rankedOrder1.map((r) => r.video.externalVideoId),
    rankedOrder2.map((r) => r.video.externalVideoId),
    'Ranking output must be invariant to input permutation',
  );
  assert.ok(compareScoredVideosDeterministic(rankedOrder1[0]!, rankedOrder1[1]!) < 0);

  // Cross-unit deduplication in assembleSequentialFeed: Unit 2 picks BBBBBBBBBBB instead of repeating AAAAAAAAAAA
  const unit1: SubTopicUnit = { ...sampleSubTopic, unitId: 'p1_u1', pageNumber: 1, orderIndex: 1 };
  const unit2: SubTopicUnit = { ...sampleSubTopic, unitId: 'p1_u2', pageNumber: 1, orderIndex: 2 };
  const pages: PageUnit[] = [
    { pageNumber: 1, mainTopics: ['Binary Search'], subTopics: [unit1, unit2] },
  ];

  const plan = assembleSequentialFeed({
    pages,
    candidatesByUnitAndLang: {
      p1_u1: { en: [tieA, tieB] },
      p1_u2: { en: [tieA, tieB] },
    },
    config: {
      targetLanguages: ['en'],
      maxDurationSeconds: 180,
      minAccuracyThreshold: 80,
    },
  });

  assert.equal(plan.items.length, 2);
  assert.equal(plan.items[0]?.kind, 'VIDEO_REEL');
  assert.equal(plan.items[1]?.kind, 'VIDEO_REEL');
  if (plan.items[0]?.kind === 'VIDEO_REEL' && plan.items[1]?.kind === 'VIDEO_REEL') {
    assert.equal(plan.items[0].primaryVideo.video.externalVideoId, 'AAAAAAAAAAA');
    assert.equal(plan.items[1].primaryVideo.video.externalVideoId, 'BBBBBBBBBBB');
    assert.equal(
      plan.items[0].primaryVideo.relevanceScore,
      plan.items[0].primaryVideo.accuracyScore,
    );
  }
});

// ============================================================================
// Wave 3 Unit Tests — Sequential Feed Integrity, 5 States, Multilingual Isolation & Targeted Cache Keys
// ============================================================================

test('Wave 3: sequential feed preserves strict (pageNumber ASC, orderIndex ASC), rejects duplicates, and never reorders by popularity', () => {
  const unitP1U2: SubTopicUnit = {
    unitId: 'p1_u2',
    pageNumber: 1,
    orderIndex: 2,
    title: 'Binary Search Edge Cases',
    conceptSummary: 'Handling empty arrays and integer overflow in midpoint calculation for binary search.',
    keywordsPrimary: ['Binary Search', 'Overflow'],
    keywordsEnglish: ['Binary Search', 'Midpoint Overflow'],
    searchQueries: { en: ['Binary Search midpoint overflow #shorts'] },
  };
  const unitP1U1: SubTopicUnit = {
    ...sampleSubTopic,
    unitId: 'p1_u1',
    pageNumber: 1,
    orderIndex: 1,
  };
  const unitP3U1: SubTopicUnit = {
    unitId: 'p3_u1',
    pageNumber: 3,
    orderIndex: 1,
    title: 'Hash Table Load Factor',
    conceptSummary: 'Resizing hash tables when load factor exceeds 0.75 preserves O(1) amortized lookup.',
    keywordsPrimary: ['Hash Table', 'Load Factor'],
    keywordsEnglish: ['Hash Table', 'Load Factor'],
    searchQueries: { en: ['Hash Table load factor explained #shorts'] },
  };

  // Deliberately pass pages & subTopics shuffled AND duplicate unitP1U1 on page 1
  const pages: PageUnit[] = [
    { pageNumber: 3, mainTopics: ['Hashing'], subTopics: [unitP3U1] },
    { pageNumber: 1, mainTopics: ['Binary Search'], subTopics: [unitP1U2, unitP1U1, unitP1U1] },
  ];

  // Give later units massive viral view counts to confirm zero popularity-based reordering
  const lowViewsUnit1: VideoCandidateForScoring = {
    video: makeVideo({
      id: 'v-low',
      externalVideoId: 'LowViews001',
      externalUrl: 'https://www.youtube.com/watch?v=LowViews001',
      title: 'Binary Search in Sorted Array O(log n)',
      description: 'Binary search halves a sorted array for O(log n) logarithmic complexity.',
      channelTitle: 'CS Lessons',
      viewCount: 1_200,
      likeCount: 60,
      durationSeconds: 100,
    }),
    likeCount: 60,
  };
  const megaViewsUnit3: VideoCandidateForScoring = {
    video: makeVideo({
      id: 'v-mega',
      externalVideoId: 'MegaViews03',
      externalUrl: 'https://www.youtube.com/watch?v=MegaViews03',
      title: 'Hash Table Load Factor Resizing Explained',
      description: 'Resizing hash tables when load factor exceeds 0.75 preserves O(1) lookup.',
      channelTitle: 'Fireship',
      viewCount: 9_000_000,
      likeCount: 500_000,
      durationSeconds: 95,
    }),
    likeCount: 500_000,
  };

  const plan = assembleSequentialFeed({
    pages,
    config: { targetLanguages: ['en'], maxDurationSeconds: 180, minAccuracyThreshold: 80 },
    candidatesByUnitAndLang: {
      p1_u1: { en: [lowViewsUnit1] },
      p1_u2: { en: [] },
      p3_u1: { en: [megaViewsUnit3] },
    },
    retrievalStatusByUnitAndLang: {
      p1_u1: { en: 'OK' },
      p1_u2: { en: 'EMPTY_RESULTS' },
      p3_u1: { en: 'OK' },
    },
  });

  // Duplicate p1_u1 is deduplicated -> exactly 3 logical feed slots in strict document order
  assert.deepEqual(
    plan.items.map((item) => `${item.pageNumber}:${item.orderIndex}:${item.unitId}`),
    ['1:1:p1_u1', '1:2:p1_u2', '3:1:p3_u1'],
  );
  // First slot keeps low-views p1_u1; last slot keeps mega-views p3_u1 (never reordered by popularity)
  assert.equal(plan.items[0]?.kind, 'VIDEO_REEL');
  assert.equal(plan.items[1]?.kind, 'CONCEPT_FALLBACK_CARD');
  assert.equal(plan.items[2]?.kind, 'VIDEO_REEL');
});

test('Wave 3: assembleSequentialFeed + resolveSubTopicDisplayState produce all 5 exact resolution states without dropping concepts', () => {
  const units: SubTopicUnit[] = [1, 2, 3, 4, 5].map((orderIndex) => ({
    ...sampleSubTopic,
    unitId: `p1_u${orderIndex}`,
    pageNumber: 1,
    orderIndex,
    title:
      orderIndex === 1
        ? 'Binary Search Complexity'
        : `Concept Unit ${orderIndex}`,
  }));

  const pages: PageUnit[] = [{ pageNumber: 1, mainTopics: ['Algorithms'], subTopics: units }];

  const strongEn: VideoCandidateForScoring = {
    video: makeVideo({
      id: 'v-strong-1',
      externalVideoId: 'StrongEn001',
      externalUrl: 'https://www.youtube.com/watch?v=StrongEn001',
      title: 'Binary Search Complexity — O(log n) in Sorted Array',
      description: 'Binary search divides a sorted array in half to achieve O(log n).',
      channelTitle: 'Fireship',
      durationSeconds: 100,
    }),
    likeCount: 25_000,
  };

  const plan = assembleSequentialFeed({
    pages,
    config: { targetLanguages: ['en'], maxDurationSeconds: 180, minAccuracyThreshold: 80 },
    candidatesByUnitAndLang: {
      p1_u1: { en: [strongEn] },
      p1_u2: { en: [] },
      p1_u3: { en: [] },
      p1_u4: { en: [] },
      p1_u5: { en: [] },
    },
    retrievalStatusByUnitAndLang: {
      p1_u1: { en: 'OK' },
      p1_u2: { en: 'SEARCHING' },
      p1_u3: { en: 'NETWORK_ERROR' },
      p1_u4: { en: 'EMPTY_RESULTS' },
      p1_u5: { en: 'PROVIDER_UNCONFIGURED' },
    },
    pendingUnitIds: new Set(['p1_u2']),
  });

  assert.equal(plan.items.length, 5, 'Failures must never silently delete concepts from the sequential plan');
  assert.deepEqual(
    plan.items.map((item) => resolveSubTopicDisplayState(item)),
    ['VideoAvailable', 'Searching', 'SearchFailed', 'NoSuitableVideo', 'ConceptFallback'],
  );
  if (plan.items[2]?.kind === 'CONCEPT_FALLBACK_CARD') {
    assert.equal(plan.items[2].failureCategory, 'NETWORK_ERROR');
  }
});

test('Wave 3: multilingual tabs isolate languages and avoid repeating the exact same video across AR and EN when alternatives exist', () => {
  // Bilingual clip valid for AR and EN with identical video ID vs distinct EN alternative
  const sharedClipEn: VideoCandidateForScoring = {
    video: makeVideo({
      id: 'v-shared',
      externalVideoId: 'SharedClip1',
      externalUrl: 'https://www.youtube.com/watch?v=SharedClip1',
      title: 'Binary Search Explained — البحث الثنائي',
      description: 'Binary search divides a sorted array in half at every step for O(log n).',
      channelTitle: 'Fireship',
      language: 'en',
      durationSeconds: 100,
    }),
    likeCount: 20_000,
  };
  const sharedClipAsAr: VideoCandidateForScoring = {
    video: makeVideo({
      id: 'v-shared-ar',
      externalVideoId: 'SharedClip1',
      externalUrl: 'https://www.youtube.com/watch?v=SharedClip1',
      title: 'شرح البحث الثنائي Binary Search في المصفوفة المرتبة',
      description: 'شرح Binary Search وتقسيم Sorted Array لتحقيق O(log n).',
      channelTitle: 'Elzero Web School',
      language: 'ar',
      durationSeconds: 100,
    }),
    likeCount: 20_000,
    defaultAudioLanguage: 'ar',
  };
  const distinctEnClip: VideoCandidateForScoring = {
    video: makeVideo({
      id: 'v-en-distinct',
      externalVideoId: 'DistinctEn2',
      externalUrl: 'https://www.youtube.com/watch?v=DistinctEn2',
      title: 'Binary Search in a Sorted Array — O(log n) Tutorial',
      description: 'Binary search divides a sorted array in half at every step for O(log n).',
      channelTitle: 'Khan Academy',
      language: 'en',
      durationSeconds: 110,
    }),
    likeCount: 15_000,
    defaultAudioLanguage: 'en',
  };

  const plan = assembleSequentialFeed({
    pages: [{ pageNumber: 1, mainTopics: ['Search'], subTopics: [sampleSubTopic] }],
    config: { targetLanguages: ['ar', 'en'], maxDurationSeconds: 180, minAccuracyThreshold: 80 },
    candidatesByUnitAndLang: {
      p1_u1: {
        ar: [sharedClipAsAr],
        en: [sharedClipEn, distinctEnClip],
      },
    },
  });

  assert.equal(plan.items.length, 1);
  assert.equal(plan.items[0]?.kind, 'VIDEO_REEL');
  if (plan.items[0]?.kind === 'VIDEO_REEL') {
    assert.equal(plan.items[0].matchedVideosByLang.ar?.video.externalVideoId, 'SharedClip1');
    assert.equal(
      plan.items[0].matchedVideosByLang.en?.video.externalVideoId,
      'DistinctEn2',
      'EN tab must pick DistinctEn2 instead of duplicating SharedClip1 across AR and EN tabs',
    );
  }
});

test('Wave 3: resolveTargetedFallbackCacheKeys computes only cache keys scoped to the requested concept, language, and duration', () => {
  const keys300En = resolveTargetedFallbackCacheKeys({
    subTopic: sampleSubTopic,
    topicHash: 'abc123',
    languages: ['en'],
    maxDurationSeconds: 300,
  });

  assert.ok(keys300En.some((k) => k.startsWith('seq:v2:en:any:max300:')));
  assert.ok(keys300En.every((k) => k.includes(':en:') && k.includes(':max300:')));
  assert.equal(keys300En.some((k) => k.includes(':ar:') || k.includes(':max180:')), false);
});

test('DOCUMENT_MODE sequential curation allows horizontal videos in hard gates, adds +12 vertical Shorts bonus capped at 100, and ranks vertical Shorts first on similar relevance', () => {
  const sharedMeta = {
    title: 'Binary Search in a Sorted Array',
    description: 'How binary search halves a sorted array for logarithmic time complexity.',
    channelId: 'ch-algo',
    channelTitle: 'Algo School',
    durationSeconds: 70,
    language: 'en' as const,
    viewCount: 18_000,
  };

  const horizontalCandidate: VideoCandidateForScoring = {
    video: makeVideo({
      ...sharedMeta,
      id: 'vid-doc-h',
      externalVideoId: 'AAA_Horiz01',
      externalUrl: 'https://www.youtube.com/watch?v=AAA_Horiz01',
      isVertical: false,
      width: 200,
      height: 113,
    }),
    likeCount: 600,
    defaultAudioLanguage: 'en',
  };

  const verticalCandidate: VideoCandidateForScoring = {
    video: makeVideo({
      ...sharedMeta,
      id: 'vid-doc-v',
      externalVideoId: 'ZZZ_Vert002',
      externalUrl: 'https://www.youtube.com/shorts/ZZZ_Vert002',
      isVertical: true,
      width: 113,
      height: 200,
    }),
    likeCount: 600,
    defaultAudioLanguage: 'en',
  };

  // 1. Both orientations pass DOCUMENT_MODE hard gates
  const horizGate = evaluateHardGates(horizontalCandidate, 'en', 180);
  const vertGate = evaluateHardGates(verticalCandidate, 'en', 180);
  assert.equal(horizGate.passed, true, 'Horizontal educational videos must remain allowed in DOCUMENT_MODE');
  assert.equal(vertGate.passed, true, 'Vertical Shorts must remain allowed in DOCUMENT_MODE');

  // 2. Vertical Shorts receive +12 priority boost capped at 100
  const horizScore = calculateRelevanceScore(sampleSubTopic, horizontalCandidate, 180);
  const vertScore = calculateRelevanceScore(sampleSubTopic, verticalCandidate, 180);
  assert.equal(VERTICAL_SHORTS_PRIORITY_BONUS, 12);
  assert.equal(
    vertScore.totalScore,
    Math.min(100, horizScore.totalScore + VERTICAL_SHORTS_PRIORITY_BONUS),
    'Vertical Short should receive +12 boost capped at 100 in calculateRelevanceScore',
  );

  // 3. rankSubTopicCandidates puts vertical Short first while keeping horizontal candidate eligible
  const rankedBoth = rankSubTopicCandidates({
    subTopic: sampleSubTopic,
    language: 'en',
    maxDurationSeconds: 180,
    minRelevanceThreshold: 60,
    candidates: [horizontalCandidate, verticalCandidate],
  });
  assert.equal(rankedBoth.length, 2);
  assert.equal(rankedBoth[0]?.video.externalVideoId, 'ZZZ_Vert002');
  assert.equal(rankedBoth[1]?.video.externalVideoId, 'AAA_Horiz01');

  // 4. Even when both hit the 100 score cap, deterministic tie-breaker ranks vertical Short ahead of horizontal
  const cappedHoriz = { ...rankedBoth[1]!, relevanceScore: 100 };
  const cappedVert = { ...rankedBoth[0]!, relevanceScore: 100 };
  assert.ok(compareScoredVideosDeterministic(cappedVert, cappedHoriz) < 0);

  // 5. When no vertical Short exists, high-relevance horizontal video is still selected cleanly
  const horizontalOnly = rankSubTopicCandidates({
    subTopic: sampleSubTopic,
    language: 'en',
    maxDurationSeconds: 180,
    minRelevanceThreshold: 60,
    candidates: [horizontalCandidate],
  });
  assert.equal(horizontalOnly.length, 1);
  assert.equal(horizontalOnly[0]?.video.externalVideoId, 'AAA_Horiz01');
});



