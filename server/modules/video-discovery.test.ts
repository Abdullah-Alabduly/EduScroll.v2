import test from 'node:test';
import assert from 'node:assert/strict';
import { EduScrollStore, store as globalStore } from '../store';
import {
  computeInterestPreferenceSignature,
  hasPreparedInterestFallbackCache,
  invalidatePreparedInterestFallbackCache,
  prepareInterestFallbackSilently,
} from './recommendation-service';
import {
  buildPreferenceDiscoveryCacheSuffix,
  classifyYouTubeHttpError,
  parseConfiguredYouTubeApiKeys,
  parseIso8601Duration,
  prioritizeSubTopicQueries,
  YouTubeDataApiAdapter,
} from './video-discovery';
import { MultiProviderOrchestrator } from '../../src/services/videoProviders/orchestrator';
import { formatStructuredLogEntry, redactSensitiveText } from './shared';
import {
  buildQueryCacheKey,
  buildSubTopicCacheKey,
  buildTargetedSubTopicQueries,
  calculateRelevanceScore,
  computeNormalizedConceptKey,
  type SubTopicUnit,
} from '../../src/shared/sequential-curation';

test('parseConfiguredYouTubeApiKeys parses primary, secondary, tertiary, and comma-separated keys in priority order without duplicates', () => {
  const keys = parseConfiguredYouTubeApiKeys({
    YOUTUBE_API_KEY: ' key-one ',
    YOUTUBE_API_KEY_2: 'key-two',
    YOUTUBE_API_KEYS: 'key-two, key-three , , key-one',
  });

  assert.equal(keys.length, 3);
  assert.deepEqual(
    keys.map((k) => ({ key: k.key, slot: k.slot })),
    [
      { key: 'key-one', slot: 'YOUTUBE' },
      { key: 'key-two', slot: 'YOUTUBE_2' },
      { key: 'key-three', slot: 'YOUTUBE_3' },
    ],
  );
});

test('EduScrollStore tracks YouTube quota independently per key slot and aggregates circuit mode across keys', () => {
  const memStore = new EduScrollStore(':memory:');
  const dateKey = '2026-11-30';

  // Exhaust key 1 (>= 95% of 10,000)
  memStore.recordQuotaUsage(9_600, dateKey, 'YOUTUBE');
  assert.equal(memStore.getQuotaCircuitMode(dateKey, 'YOUTUBE').mode, 'CACHE_ONLY');
  assert.equal(memStore.getQuotaCircuitMode(dateKey, 'YOUTUBE_2').mode, 'NORMAL');

  // With 2 keys configured, aggregate stays NORMAL and points to key index 1 (YOUTUBE_2)
  const aggWithSecondKey = memStore.getAggregateQuotaCircuitMode(2, dateKey);
  assert.equal(aggWithSecondKey.mode, 'NORMAL');
  assert.equal(aggWithSecondKey.activeKeyIndex, 1);
  assert.equal(aggWithSecondKey.usedUnits, 9_600);
  assert.equal(aggWithSecondKey.dailyLimit, 20_000);

  // Exhaust key 2 as well -> aggregate transitions to CACHE_ONLY
  memStore.markQuotaExhausted(dateKey, 'YOUTUBE_2');
  const aggBothExhausted = memStore.getAggregateQuotaCircuitMode(2, dateKey);
  assert.equal(aggBothExhausted.mode, 'CACHE_ONLY');
  assert.equal(aggBothExhausted.activeKeyIndex, null);

  memStore.close();
});

test('YouTubeDataApiAdapter automatically fails over to Key 2 when Key 1 returns HTTP 403 quotaExceeded', async () => {
  const memStore = new EduScrollStore(':memory:');
  const adapter = new YouTubeDataApiAdapter(memStore, () =>
    parseConfiguredYouTubeApiKeys({
      YOUTUBE_API_KEY: 'PRIMARY_KEY_EXHAUSTED',
      YOUTUBE_API_KEY_2: 'SECONDARY_KEY_HEALTHY',
    }),
  );

  const calledKeys: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const key = new URL(urlStr).searchParams.get('key') ?? '';
    calledKeys.push(key);

    if (key === 'PRIMARY_KEY_EXHAUSTED') {
      return new Response(
        JSON.stringify({
          error: {
            code: 403,
            errors: [{ reason: 'quotaExceeded' }],
          },
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } },
      );
    }

    return new Response(
      JSON.stringify({ items: [{ id: { videoId: 'MFhxShGxHWc' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;

  try {
    const result = await adapter.fetchWithKeyFailover(
      (apiKey) => {
        const u = new URL('https://www.googleapis.com/youtube/v3/search');
        u.searchParams.set('key', apiKey);
        return u;
      },
      100,
      'search',
    );

    assert.equal(result.ok, true);
    assert.equal(result.slot, 'YOUTUBE_2');
    assert.deepEqual(calledKeys, ['PRIMARY_KEY_EXHAUSTED', 'SECONDARY_KEY_HEALTHY']);

    // Key 1 must now be marked exhausted (CACHE_ONLY) while Key 2 recorded 100 units and stays NORMAL
    assert.equal(memStore.getQuotaCircuitMode(undefined, 'YOUTUBE').mode, 'CACHE_ONLY');
    assert.equal(memStore.getQuotaCircuitMode(undefined, 'YOUTUBE_2').mode, 'NORMAL');
    assert.equal(memStore.getQuotaCircuitMode(undefined, 'YOUTUBE_2').usedUnits, 100);
  } finally {
    globalThis.fetch = originalFetch;
    memStore.close();
  }
});

// ============================================================================
// Wave 2 Unit & Integration Tests — Search Efficiency, Quota Protection,
// Caching, Hard Gates, Concurrency, Backoff, and Failure vs Empty Semantics
// ============================================================================

const binarySearchSubTopic: SubTopicUnit = {
  unitId: 'p1_u1',
  pageNumber: 1,
  orderIndex: 1,
  title: 'Binary Search',
  conceptSummary:
    'Binary search repeatedly halves a sorted array to find a target in O(log n) logarithmic time.',
  keywordsPrimary: ['Binary Search', 'Sorted Array', 'O(log n)'],
  keywordsEnglish: ['Binary Search', 'Sorted Array', 'O(log n)'],
  searchQueries: {
    en: [
      'algorithms tutorial overview',
      'Binary Search sorted array in 100 seconds #shorts',
      'Binary Search explained simply',
    ],
    ar: ['شرح البحث الثنائي Binary Search في دقيقة #shorts', 'البحث الثنائي شرح قصير'],
  },
};

function makeYouTubeVideoDetailItem(overrides: {
  id: string;
  title: string;
  description?: string;
  channelId?: string;
  channelTitle?: string;
  duration?: string;
  defaultAudioLanguage?: string;
  privacyStatus?: string;
  uploadStatus?: string;
  embeddable?: boolean;
  liveBroadcastContent?: string;
  viewCount?: string;
  likeCount?: string;
}) {
  return {
    id: overrides.id,
    snippet: {
      title: overrides.title,
      description:
        overrides.description ??
        'Binary search halves a sorted array each step to achieve O(log n) logarithmic time complexity.',
      channelId: overrides.channelId ?? 'ch-fireship',
      channelTitle: overrides.channelTitle ?? 'Fireship',
      publishedAt: '2025-08-01T00:00:00.000Z',
      defaultAudioLanguage: overrides.defaultAudioLanguage ?? 'en',
      liveBroadcastContent: overrides.liveBroadcastContent ?? 'none',
      thumbnails: {
        high: { url: `https://i.ytimg.com/vi/${overrides.id}/hqdefault.jpg` },
      },
    },
    contentDetails: {
      duration: overrides.duration ?? 'PT1M45S',
    },
    status: {
      embeddable: overrides.embeddable ?? true,
      privacyStatus: overrides.privacyStatus ?? 'public',
      uploadStatus: overrides.uploadStatus ?? 'processed',
    },
    statistics: {
      viewCount: overrides.viewCount ?? '420000',
      likeCount: overrides.likeCount ?? '24000',
    },
  };
}

test('Wave 2: parseIso8601Duration handles standard, day-bearing, and invalid ISO-8601 strings safely', () => {
  assert.equal(parseIso8601Duration('PT1M30S'), 90);
  assert.equal(parseIso8601Duration('PT45S'), 45);
  assert.equal(parseIso8601Duration('PT1H2M3S'), 3723);
  assert.equal(parseIso8601Duration('P1DT2H'), 93600);
  assert.equal(parseIso8601Duration('PT'), 0);
  assert.equal(parseIso8601Duration('PT0S'), 0);
  assert.equal(parseIso8601Duration(''), 0);
  assert.equal(parseIso8601Duration('invalid-duration'), 0);
});

test('Wave 2: prioritizeSubTopicQueries ranks exact technical queries ahead of broad queries', () => {
  const ordered = prioritizeSubTopicQueries(binarySearchSubTopic, [
    'algorithms tutorial overview',
    'Binary Search sorted array in 100 seconds #shorts',
    'computer science basics',
  ]);
  assert.equal(ordered[0], 'Binary Search sorted array in 100 seconds #shorts');
});

test('Wave 2: EduScrollStore isolates corrupt cache rows, supports prefix invalidation, and purges expired entries', () => {
  const memStore = new EduScrollStore(':memory:');
  try {
    const vid = memStore.upsertVideo({
      provider: 'YOUTUBE',
      externalVideoId: 'ValidCache1',
      title: 'Binary Search in 100 Seconds',
      description: 'Sorted array halving O(log n)',
      channelId: 'ch-1',
      channelTitle: 'Fireship',
      thumbnailUrl: 'https://i.ytimg.com/vi/ValidCache1/hqdefault.jpg',
      durationSeconds: 100,
      language: 'en',
      publishedAt: '2025-01-01T00:00:00.000Z',
      viewCount: 1000,
      likeCount: 100,
      embeddable: true,
      externalUrl: 'https://www.youtube.com/watch?v=ValidCache1',
      cachedAt: '2026-11-30T00:00:00.000Z',
    });

    memStore.setCachedDiscovery({
      cacheKey: 'seq:v2:en:short:max180:binary_search',
      normalizedQuery: 'Binary Search [en]',
      language: 'en',
      videoIds: [vid.id],
      ttlMs: 60_000,
    });
    memStore.setCachedDiscovery({
      cacheKey: 'seq:v2:ar:short:max180:binary_search',
      normalizedQuery: 'Binary Search [ar]',
      language: 'ar',
      videoIds: [vid.id],
      ttlMs: 60_000,
    });

    // Inject corrupt JSON directly into SQLite for a third row and verify safe isolation + auto-eviction
    const rawDb = (
      memStore as unknown as {
        db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } };
      }
    ).db;
    rawDb
      .prepare(
        `INSERT INTO discovery_query_cache (cache_key, provider, normalized_query, language, video_ids_json, expires_at, created_at)
         VALUES (?, 'YOUTUBE', ?, ?, ?, ?, ?)`,
      )
      .run(
        'seq:v2:en:short:max180:corrupt_row',
        'corrupt',
        'en',
        '{broken-json',
        new Date(Date.now() + 60_000).toISOString(),
        new Date().toISOString(),
      );

    assert.equal(memStore.getCachedDiscovery('seq:v2:en:short:max180:corrupt_row'), null);

    // Prefix invalidation removes only matching prefix entries
    const deletedEn = memStore.invalidateCachedDiscovery('seq:v2:en:', { prefix: true });
    assert.equal(deletedEn, 1);
    assert.equal(memStore.getCachedDiscovery('seq:v2:en:short:max180:binary_search'), null);
    assert.equal(memStore.getCachedDiscovery('seq:v2:ar:short:max180:binary_search')?.length, 1);

    // Expired purge removes past-TTL rows cleanly
    memStore.setCachedDiscovery({
      cacheKey: 'seq:v2:en:short:max180:expired_row',
      normalizedQuery: 'expired',
      language: 'en',
      videoIds: [vid.id],
      ttlMs: 1,
    });
    const purged = memStore.purgeExpiredDiscoveryCache(Date.now() + 5_000);
    assert.ok(purged >= 1);
  } finally {
    memStore.close();
  }
});

test('Wave 2 Integration: concept -> YouTube retrieval -> Hard Gates -> relevance scoring with technical query prioritization and early-stop', async () => {
  const memStore = new EduScrollStore(':memory:');
  const searchQueriesExecuted: string[] = [];

  const mockFetch = (async (input: string | URL | Request) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
    );

    if (url.pathname.endsWith('/search')) {
      searchQueriesExecuted.push(url.searchParams.get('q') ?? '');
      return new Response(
        JSON.stringify({
          items: [
            { id: { videoId: 'StrongVid01' } },
            { id: { videoId: 'TooLongVid2' } },
            { id: { videoId: 'PrivateVid3' } },
            { id: { videoId: 'WrongLang04' } },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (url.pathname.endsWith('/videos')) {
      return new Response(
        JSON.stringify({
          items: [
            makeYouTubeVideoDetailItem({
              id: 'StrongVid01',
              title: 'Binary Search in Sorted Array — O(log n) in 100 Seconds #shorts',
              duration: 'PT1M42S',
              defaultAudioLanguage: 'en',
            }),
            makeYouTubeVideoDetailItem({
              id: 'TooLongVid2',
              title: 'Binary Search Full 10 Minute Lecture',
              duration: 'PT10M0S',
              defaultAudioLanguage: 'en',
            }),
            makeYouTubeVideoDetailItem({
              id: 'PrivateVid3',
              title: 'Binary Search Private Clip',
              duration: 'PT1M30S',
              privacyStatus: 'private',
              defaultAudioLanguage: 'en',
            }),
            makeYouTubeVideoDetailItem({
              id: 'WrongLang04',
              title: 'شرح البحث الثنائي بالعربي في دقيقة',
              description: 'شرح خوارزمية البحث الثنائي في مصفوفة مرتبة',
              duration: 'PT1M15S',
              defaultAudioLanguage: 'ar',
            }),
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const adapter = new YouTubeDataApiAdapter(
    memStore,
    () => parseConfiguredYouTubeApiKeys({ YOUTUBE_API_KEY: 'TEST_KEY_1' }),
    {
      fetchImpl: mockFetch,
      minRequestIntervalMs: 0,
      retryBaseDelayMs: 1,
      earlyStopRelevanceThreshold: 85,
    },
  );

  try {
    const res = await adapter.discoverForSubTopicLanguage({
      subTopic: binarySearchSubTopic,
      language: 'en',
      maxDurationSeconds: 180,
      minRelevanceThreshold: 80,
      maxQueries: 3,
    });

    assert.equal(res.retrievalStatus, 'OK');
    assert.equal(res.fromCache, false);
    assert.equal(res.earlyStopped, true, 'Must early-stop after Query 1 returns a strong verified candidate');
    assert.equal(res.networkCallsMade, 1, 'Query 2 and Query 3 must be skipped to protect quota');
    assert.equal(searchQueriesExecuted.length, 1);
    assert.equal(
      searchQueriesExecuted[0],
      'Binary Search sorted array in 100 seconds #shorts',
      'Must execute exact technical query before broad overview query',
    );
    // Hard gates must filter out TooLongVid2 (>180s), PrivateVid3 (private), and WrongLang04 (Arabic)
    assert.equal(res.candidates.length, 1);
    assert.equal(res.candidates[0]?.video.externalVideoId, 'StrongVid01');
    const score = calculateRelevanceScore(binarySearchSubTopic, res.candidates[0]!, 180);
    assert.ok(score.relevanceScore >= 85);
  } finally {
    memStore.close();
  }
});

test('Wave 2 Integration: cache hit reuse, strict duration/language key isolation, and Hard Gate re-validation on cache read', async () => {
  const memStore = new EduScrollStore(':memory:');
  let searchCallCount = 0;

  const mockFetch = (async (input: string | URL | Request) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
    );
    const lang = url.searchParams.get('relevanceLanguage') ?? 'en';

    if (url.pathname.endsWith('/search')) {
      searchCallCount += 1;
      const vidId = lang === 'ar' ? 'ArCached001' : 'EnCached001';
      return new Response(JSON.stringify({ items: [{ id: { videoId: vidId } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.pathname.endsWith('/videos')) {
      const id = url.searchParams.get('id') ?? '';
      if (id.includes('ArCached001')) {
        return new Response(
          JSON.stringify({
            items: [
              makeYouTubeVideoDetailItem({
                id: 'ArCached001',
                title: 'شرح البحث الثنائي Binary Search في دقيقة',
                description: 'شرح مبسط لخوارزمية البحث الثنائي في مصفوفة مرتبة.',
                channelTitle: 'دروس أونلاين',
                duration: 'PT1M20S',
                defaultAudioLanguage: 'ar',
              }),
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          items: [
            makeYouTubeVideoDetailItem({
              id: 'EnCached001',
              title: 'Binary Search in Sorted Array O(log n) Explained',
              duration: 'PT2M10S', // 130 seconds
              defaultAudioLanguage: 'en',
            }),
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const adapter = new YouTubeDataApiAdapter(
    memStore,
    () => parseConfiguredYouTubeApiKeys({ YOUTUBE_API_KEY: 'TEST_KEY_CACHE' }),
    { fetchImpl: mockFetch, minRequestIntervalMs: 0, retryBaseDelayMs: 1 },
  );

  try {
    // 1. Cold fetch EN (max 180s)
    const first = await adapter.discoverForSubTopicLanguage({
      subTopic: binarySearchSubTopic,
      language: 'en',
      maxDurationSeconds: 180,
      maxQueries: 1,
    });
    assert.equal(first.fromCache, false);
    assert.equal(first.networkCallsMade, 1);
    assert.equal(searchCallCount, 1);

    // 2. Warm repeat EN (max 180s) -> CACHE_HIT with 0 network calls
    const second = await adapter.discoverForSubTopicLanguage({
      subTopic: binarySearchSubTopic,
      language: 'en',
      maxDurationSeconds: 180,
      maxQueries: 1,
    });
    assert.equal(second.fromCache, true);
    assert.equal(second.retrievalStatus, 'CACHE_HIT');
    assert.equal(second.networkCallsMade, 0);
    assert.equal(searchCallCount, 1);

    // 3. Different language AR -> independent cache miss, must fetch AR without polluting EN
    const arRes = await adapter.discoverForSubTopicLanguage({
      subTopic: binarySearchSubTopic,
      language: 'ar',
      maxDurationSeconds: 180,
      maxQueries: 1,
    });
    assert.equal(arRes.fromCache, false);
    assert.equal(arRes.candidates[0]?.video.externalVideoId, 'ArCached001');
    assert.equal(searchCallCount, 2);

    // 4. Different maxDurationSeconds (300s) -> distinct cache key, misses cache
    const expanded = await adapter.discoverForSubTopicLanguage({
      subTopic: binarySearchSubTopic,
      language: 'en',
      maxDurationSeconds: 300,
      maxQueries: 1,
    });
    assert.equal(expanded.fromCache, false);
    assert.equal(searchCallCount, 3);

    // 5. Mutate cached video to exceed duration -> Hard Gates re-validation drops it on cache hit
    memStore.upsertVideo({
      ...first.candidates[0]!.video,
      durationSeconds: 290,
    });
    const staleRevalidated = await adapter.discoverForSubTopicLanguage({
      subTopic: binarySearchSubTopic,
      language: 'en',
      maxDurationSeconds: 180,
      maxQueries: 1,
    });
    assert.equal(staleRevalidated.fromCache, true);
    assert.equal(
      staleRevalidated.candidates.length,
      0,
      'Cached entry that violates current Hard Gates (290s > 180s) must be rejected on read',
    );
  } finally {
    memStore.close();
  }
});

test('Wave 2 Integration: concurrency bound, transient 503 exponential backoff recovery, and no-caching of transient failures vs legitimate empty results', async () => {
  const memStore = new EduScrollStore(':memory:');
  let inFlight = 0;
  let peakInFlight = 0;
  let mode: 'TRANSIENT_RECOVER' | 'PERSISTENT_503' | 'LEGIT_EMPTY' = 'TRANSIENT_RECOVER';
  let transientAttempts = 0;
  let persistentCalls = 0;
  let emptyCalls = 0;

  const mockFetch = (async (input: string | URL | Request) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
    );
    inFlight += 1;
    peakInFlight = Math.max(peakInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 15));

    try {
      if (mode === 'TRANSIENT_RECOVER') {
        if (url.pathname.endsWith('/search')) {
          transientAttempts += 1;
          if (transientAttempts <= 2) {
            return new Response('Service Unavailable', { status: 503 });
          }
          return new Response(JSON.stringify({ items: [{ id: { videoId: 'RecoverVid1' } }] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({
            items: [
              makeYouTubeVideoDetailItem({
                id: 'RecoverVid1',
                title: 'Binary Search Explained in 100 Seconds',
                duration: 'PT1M40S',
              }),
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (mode === 'PERSISTENT_503') {
        persistentCalls += 1;
        return new Response('Backend overloaded', { status: 503 });
      }

      // LEGIT_EMPTY
      emptyCalls += 1;
      return new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    } finally {
      inFlight -= 1;
    }
  }) as typeof fetch;

  const adapter = new YouTubeDataApiAdapter(
    memStore,
    () => parseConfiguredYouTubeApiKeys({ YOUTUBE_API_KEY: 'TEST_KEY_RESILIENCE' }),
    {
      fetchImpl: mockFetch,
      maxConcurrentRequests: 1,
      minRequestIntervalMs: 0,
      maxTransientRetries: 2,
      retryBaseDelayMs: 5,
    },
  );

  try {
    // 1. Concurrency bound: launch 3 concurrent fetch calls with maxConcurrentRequests=1
    mode = 'LEGIT_EMPTY';
    await Promise.all([
      adapter.fetchWithKeyFailover(
        (k) => new URL(`https://www.googleapis.com/youtube/v3/search?key=${k}&q=a`),
        100,
        'search',
      ),
      adapter.fetchWithKeyFailover(
        (k) => new URL(`https://www.googleapis.com/youtube/v3/search?key=${k}&q=b`),
        100,
        'search',
      ),
      adapter.fetchWithKeyFailover(
        (k) => new URL(`https://www.googleapis.com/youtube/v3/search?key=${k}&q=c`),
        100,
        'search',
      ),
    ]);
    assert.equal(peakInFlight, 1, 'Concurrency limiter must cap concurrent outbound requests to 1');

    // 2. Transient 503 twice -> recovers on attempt 3 via exponential backoff
    mode = 'TRANSIENT_RECOVER';
    const recovered = await adapter.discoverForSubTopicLanguage({
      subTopic: binarySearchSubTopic,
      language: 'en',
      maxDurationSeconds: 180,
      maxQueries: 1,
    });
    assert.equal(recovered.retrievalStatus, 'OK');
    assert.equal(transientAttempts, 3, 'Should fail twice with 503 and succeed on 3rd attempt');
    assert.equal(recovered.candidates[0]?.video.externalVideoId, 'RecoverVid1');

    // 3. Persistent 503 -> returns API_ERROR and MUST NOT cache empty result!
    const failingUnit: SubTopicUnit = {
      ...binarySearchSubTopic,
      unitId: 'p2_u1',
      title: 'Red-Black Trees',
      keywordsPrimary: ['Red-Black Trees'],
      keywordsEnglish: ['Red-Black Trees'],
      searchQueries: { en: ['Red-Black Trees explained #shorts'] },
    };
    mode = 'PERSISTENT_503';
    const failed = await adapter.discoverForSubTopicLanguage({
      subTopic: failingUnit,
      language: 'en',
      maxDurationSeconds: 180,
      maxQueries: 1,
    });
    assert.equal(failed.retrievalStatus, 'API_ERROR');
    assert.equal(failed.candidates.length, 0);
    assert.ok(persistentCalls >= 3);

    // When service recovers to legitimate empty, the uncached failed topic hits network instead of stale cache!
    mode = 'LEGIT_EMPTY';
    emptyCalls = 0;
    const legitEmpty = await adapter.discoverForSubTopicLanguage({
      subTopic: failingUnit,
      language: 'en',
      maxDurationSeconds: 180,
      maxQueries: 1,
    });
    assert.equal(legitEmpty.retrievalStatus, 'EMPTY_RESULTS');
    assert.equal(legitEmpty.fromCache, false);
    assert.equal(emptyCalls, 1);

    // Subsequent lookup of verified legitimate empty DOES hit cache cleanly
    const cachedEmpty = await adapter.discoverForSubTopicLanguage({
      subTopic: failingUnit,
      language: 'en',
      maxDurationSeconds: 180,
      maxQueries: 1,
    });
    assert.equal(cachedEmpty.fromCache, true);
    assert.equal(cachedEmpty.retrievalStatus, 'CACHE_HIT');
    assert.equal(emptyCalls, 1);
  } finally {
    memStore.close();
  }
});

// ============================================================================
// Wave 3 Tests — Targeted Cache Invalidation, Network/Unsupported Failures, Observability Redaction
// ============================================================================

test('Wave 3: invalidateSubTopicDurationCache invalidates ONLY targeted concept+duration keys and leaves unrelated entries untouched', () => {
  const memStore = new EduScrollStore(':memory:');
  const adapter = new YouTubeDataApiAdapter(
    memStore,
    () => parseConfiguredYouTubeApiKeys({ YOUTUBE_API_KEY: 'TEST_KEY_INVALIDATE' }),
  );

  try {
    const vid = memStore.upsertVideo({
      provider: 'YOUTUBE',
      externalVideoId: 'TargetInv01',
      title: 'Binary Search',
      description: 'Binary search tutorial',
      channelId: 'ch-1',
      channelTitle: 'Fireship',
      thumbnailUrl: 'https://i.ytimg.com/vi/TargetInv01/hqdefault.jpg',
      durationSeconds: 100,
      language: 'en',
      publishedAt: '2025-01-01T00:00:00.000Z',
      viewCount: 1000,
      likeCount: 100,
      embeddable: true,
      externalUrl: 'https://www.youtube.com/watch?v=TargetInv01',
      cachedAt: '2026-11-30T00:00:00.000Z',
    });

    const conceptIdentity = `${computeNormalizedConceptKey(binarySearchSubTopic)}_hash01`;
    const targetedSubKey300 = buildSubTopicCacheKey({
      conceptKey: conceptIdentity,
      language: 'en',
      maxDurationSeconds: 300,
      shortDurationOnly: false,
    });
    const targetedQueries = buildTargetedSubTopicQueries(binarySearchSubTopic, 'en');
    const targetedQKey300 = buildQueryCacheKey({
      query: targetedQueries[0]!,
      language: 'en',
      shortDurationOnly: false,
      maxDurationSeconds: 300,
    });
    const untouchedKey180 = buildSubTopicCacheKey({
      conceptKey: conceptIdentity,
      language: 'en',
      maxDurationSeconds: 180,
      shortDurationOnly: true,
    });
    const unrelatedConceptKey = buildSubTopicCacheKey({
      conceptKey: 'red_black_trees_hash99',
      language: 'en',
      maxDurationSeconds: 300,
      shortDurationOnly: false,
    });

    for (const k of [targetedSubKey300, targetedQKey300, untouchedKey180, unrelatedConceptKey]) {
      memStore.setCachedDiscovery({
        cacheKey: k,
        normalizedQuery: 'test',
        language: 'en',
        videoIds: [vid.id],
        ttlMs: 60_000,
      });
    }

    const removed = adapter.invalidateSubTopicDurationCache({
      subTopic: binarySearchSubTopic,
      topicHash: 'hash01',
      languages: ['en'],
      maxDurationSeconds: 300,
    });

    assert.ok(removed >= 2);
    assert.equal(memStore.getCachedDiscovery(targetedSubKey300), null);
    assert.equal(memStore.getCachedDiscovery(targetedQKey300), null);
    assert.equal(memStore.getCachedDiscovery(untouchedKey180)?.length, 1);
    assert.equal(memStore.getCachedDiscovery(unrelatedConceptKey)?.length, 1);
  } finally {
    memStore.close();
  }
});

test('Wave 3: discoverForSubTopicLanguage isolates UNSUPPORTED_LANGUAGE and NETWORK_ERROR cleanly', async () => {
  const memStore = new EduScrollStore(':memory:');
  const networkFailAdapter = new YouTubeDataApiAdapter(
    memStore,
    () => parseConfiguredYouTubeApiKeys({ YOUTUBE_API_KEY: 'TEST_NET_KEY' }),
    {
      fetchImpl: (async () => {
        throw new Error('fetch failed ECONNREFUSED ?key=AIzaSySECRET_NET_KEY');
      }) as typeof fetch,
      minRequestIntervalMs: 0,
      maxTransientRetries: 0,
      retryBaseDelayMs: 0,
    },
  );

  try {
    const unsupported = await networkFailAdapter.discoverForSubTopicLanguage({
      subTopic: binarySearchSubTopic,
      language: 'fr' as unknown as 'en',
      maxDurationSeconds: 180,
    });
    assert.equal(unsupported.retrievalStatus, 'UNSUPPORTED_LANGUAGE');
    assert.equal(unsupported.networkCallsMade, 0);

    const netErr = await networkFailAdapter.discoverForSubTopicLanguage({
      subTopic: binarySearchSubTopic,
      language: 'en',
      maxDurationSeconds: 180,
      maxQueries: 1,
    });
    assert.equal(netErr.retrievalStatus, 'NETWORK_ERROR');
    assert.equal(netErr.candidates.length, 0);
  } finally {
    memStore.close();
  }
});

test('Wave 3: structured log formatter and text redactor scrub API keys, tokens, emails, and private document text', () => {
  const scrubbed = redactSensitiveText(
    'GET https://www.googleapis.com/youtube/v3/search?key=AIzaSyDONTLEAK12345 failed Authorization: Bearer secret.jwt.token',
  );
  assert.equal(scrubbed.includes('AIzaSyDONTLEAK12345'), false);
  assert.equal(scrubbed.includes('secret.jwt.token'), false);
  assert.ok(scrubbed.includes('[REDACTED'));

  const logEntry = formatStructuredLogEntry('error', 'pipeline.test_event', {
    stage: 'DISCOVERING',
    jobId: 'sess-1',
    unitId: 'p1_u1',
    apiKey: 'AIzaSySECRET',
    token: 'refresh-tok-123',
    extractedText: 'Private student lecture PDF text',
    email: 'student@university.edu',
    nested: {
      password: 'hunter2',
      message: 'x-goog-api-key: AIzaSyNESTEDKEY999 failed',
    },
  });

  const serialized = JSON.stringify(logEntry);
  assert.equal(serialized.includes('AIzaSySECRET'), false);
  assert.equal(serialized.includes('AIzaSyNESTEDKEY999'), false);
  assert.equal(serialized.includes('refresh-tok-123'), false);
  assert.equal(serialized.includes('Private student lecture PDF text'), false);
  assert.equal(serialized.includes('student@university.edu'), false);
  assert.equal(serialized.includes('hunter2'), false);
});

test('Key rotation resets stale SQLite quota lock and in-memory YouTube circuit breaker immediately', async () => {
  const memStore = new EduScrollStore(':memory:');
  let currentKey = 'OLD_EXHAUSTED_KEY_AAA';

  const fetchMock: typeof fetch = async (input) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const key = new URL(urlStr).searchParams.get('key');
    if (key === 'OLD_EXHAUSTED_KEY_AAA') {
      return new Response(
        JSON.stringify({ error: { code: 403, errors: [{ reason: 'quotaExceeded' }] } }),
        { status: 403, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(
      JSON.stringify({ items: [{ id: { videoId: 'MFhxShGxHWc' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  const adapter = new YouTubeDataApiAdapter(
    memStore,
    () => parseConfiguredYouTubeApiKeys({ YOUTUBE_API_KEY: currentKey }),
    { fetchImpl: fetchMock, minRequestIntervalMs: 0, retryBaseDelayMs: 0 },
  );

  try {
    // 1. Exhaust old key -> locked at CACHE_ONLY in SQLite
    const firstAttempt = await adapter.fetchWithKeyFailover(
      (apiKey) => new URL(`https://www.googleapis.com/youtube/v3/search?key=${apiKey}`),
      100,
      'search',
    );
    assert.equal(firstAttempt.ok, false);
    assert.equal(firstAttempt.errorKind, 'QUOTA_EXHAUSTED');
    assert.equal(adapter.getAggregateQuotaStatus().mode, 'CACHE_ONLY');

    // Open in-memory orchestrator circuit breaker for the old key signature
    const orchestrator = new MultiProviderOrchestrator();
    orchestrator.syncYouTubeKeySignature(adapter.getConfiguredKeysSignature());
    orchestrator.openYouTubeQuotaCircuit('QUOTA_EXHAUSTED');
    assert.equal(orchestrator.isYouTubeQuotaCircuitOpen(), true);

    // 2. Rotate to a brand-new working key -> BOTH SQLite slot & circuit breaker must reset immediately
    currentKey = 'BRAND_NEW_WORKING_KEY_BBB';
    const rotated = orchestrator.syncYouTubeKeySignature(adapter.getConfiguredKeysSignature());
    assert.equal(rotated, true);
    assert.equal(orchestrator.isYouTubeQuotaCircuitOpen(), false);
    assert.equal(adapter.getAggregateQuotaStatus().mode, 'NORMAL');

    const secondAttempt = await adapter.fetchWithKeyFailover(
      (apiKey) => new URL(`https://www.googleapis.com/youtube/v3/search?key=${apiKey}`),
      100,
      'search',
    );
    assert.equal(secondAttempt.ok, true);
    assert.equal(secondAttempt.status, 200);
    assert.equal(adapter.getAggregateQuotaStatus().usedUnits, 100);
  } finally {
    memStore.close();
  }
});

test('classifyYouTubeHttpError distinguishes disabled API, invalid key, referrer restrictions, and quota exhaustion', () => {
  assert.equal(
    classifyYouTubeHttpError(
      403,
      JSON.stringify({
        error: {
          message: 'YouTube Data API v3 has not been used in project 12345 before or it is disabled.',
          errors: [{ reason: 'accessNotConfigured' }],
        },
      }),
    ).errorKind,
    'API_NOT_ENABLED',
  );

  assert.equal(
    classifyYouTubeHttpError(
      400,
      JSON.stringify({
        error: {
          message: 'API key not valid. Please pass a valid API key.',
          details: [{ reason: 'API_KEY_INVALID' }],
        },
      }),
    ).errorKind,
    'KEY_INVALID',
  );

  assert.equal(
    classifyYouTubeHttpError(
      403,
      JSON.stringify({
        error: {
          message: 'Requests from referer <empty> are blocked.',
          errors: [{ reason: 'ipRefererBlocked' }],
        },
      }),
    ).errorKind,
    'KEY_RESTRICTED',
  );

  assert.equal(
    classifyYouTubeHttpError(
      403,
      JSON.stringify({
        error: {
          message: 'The request cannot be completed because you have exceeded your quota.',
          errors: [{ reason: 'quotaExceeded' }],
        },
      }),
    ).errorKind,
    'QUOTA_EXHAUSTED',
  );
});

test('YouTubeDataApiAdapter.discoverByQueries with strictVerticalShorts rejects horizontal videos, rotates Shorts queries, and isolates cache from DOCUMENT_MODE', async () => {
  const memStore = new EduScrollStore(':memory:');
  try {
    const requestedQueries: Array<{ query: string; preferShorts?: boolean; strictShortsOnly?: boolean }> = [];
    let callNum = 0;

    const fakeZeroCostEngine = {
      async search(req: {
        query: string;
        preferShorts?: boolean;
        strictShortsOnly?: boolean;
        language?: string;
        limit?: number;
      }) {
        requestedQueries.push({
          query: req.query,
          preferShorts: req.preferShorts,
          strictShortsOnly: req.strictShortsOnly,
        });
        callNum += 1;

        if (!req.strictShortsOnly) {
          // DOCUMENT_MODE call returns a horizontal educational video
          return {
            status: 'ok' as const,
            providerUsed: 'innertube' as const,
            videos: [
              {
                id: 'yt-DocHoriz001',
                provider: 'YOUTUBE' as const,
                externalVideoId: 'DocHoriz001',
                title: 'Distributed Systems Architecture Overview',
                description: 'Full horizontal educational explanation.',
                channelId: 'ch-sys',
                channelTitle: 'Systems Academy',
                thumbnailUrl: 'https://i.ytimg.com/vi/DocHoriz001/hqdefault.jpg',
                durationSeconds: 110,
                language: 'en' as const,
                publishedAt: '2026-05-01T00:00:00.000Z',
                viewCount: 50_000,
                embeddable: true,
                externalUrl: 'https://www.youtube.com/watch?v=DocHoriz001',
                isVertical: false,
                width: 200,
                height: 113,
                cachedAt: '2026-12-01T00:00:00.000Z',
              },
            ],
            oembedVerifiedCount: 1,
            oembedRejectedCount: 0,
            fallbackUsed: false,
            errorCode: null,
          };
        }

        if (callNum === 1) {
          // First strict INTEREST_MODE query yields 1 horizontal (must be rejected) + 1 vertical Short (< 3 threshold -> triggers rotation)
          return {
            status: 'ok' as const,
            providerUsed: 'innertube' as const,
            videos: [
              {
                id: 'yt-IntHoriz999',
                provider: 'YOUTUBE' as const,
                externalVideoId: 'IntHoriz999',
                title: 'Wide Lecture That Must Be Rejected',
                description: 'Standard horizontal video.',
                channelId: 'ch-wide',
                channelTitle: 'Wide Channel',
                thumbnailUrl: 'https://i.ytimg.com/vi/IntHoriz999/hqdefault.jpg',
                durationSeconds: 90,
                language: 'en' as const,
                publishedAt: '2026-05-01T00:00:00.000Z',
                viewCount: 40_000,
                embeddable: true,
                externalUrl: 'https://www.youtube.com/watch?v=IntHoriz999',
                isVertical: false,
                width: 200,
                height: 113,
                cachedAt: '2026-12-01T00:00:00.000Z',
              },
              {
                id: 'yt-IntVert0001',
                provider: 'YOUTUBE' as const,
                externalVideoId: 'IntVert0001',
                title: 'Distributed Consensus in 45s #shorts',
                description: 'Quick visual summary.',
                channelId: 'ch-short',
                channelTitle: 'Short Edu',
                thumbnailUrl: 'https://i.ytimg.com/vi/IntVert0001/hqdefault.jpg',
                durationSeconds: 45,
                language: 'en' as const,
                publishedAt: '2026-05-01T00:00:00.000Z',
                viewCount: 30_000,
                embeddable: true,
                externalUrl: 'https://www.youtube.com/shorts/IntVert0001',
                isVertical: true,
                width: 113,
                height: 200,
                cachedAt: '2026-12-01T00:00:00.000Z',
              },
            ],
            oembedVerifiedCount: 2,
            oembedRejectedCount: 0,
            fallbackUsed: false,
            errorCode: null,
          };
        }

        // Rotated Shorts query yields additional vertical Shorts
        return {
          status: 'ok' as const,
          providerUsed: 'innertube' as const,
          videos: [
            {
              id: 'yt-IntVert0002',
              provider: 'YOUTUBE' as const,
              externalVideoId: 'IntVert0002',
              title: 'CAP Theorem Visualized #shorts',
              description: 'Quick vertical Short.',
              channelId: 'ch-short2',
              channelTitle: 'ByteShorts',
              thumbnailUrl: 'https://i.ytimg.com/vi/IntVert0002/hqdefault.jpg',
              durationSeconds: 50,
              language: 'en' as const,
              publishedAt: '2026-05-02T00:00:00.000Z',
              viewCount: 28_000,
              embeddable: true,
              externalUrl: 'https://www.youtube.com/shorts/IntVert0002',
              isVertical: true,
              width: 113,
              height: 200,
              cachedAt: '2026-12-01T00:00:00.000Z',
            },
            {
              id: 'yt-IntVert0003',
              provider: 'YOUTUBE' as const,
              externalVideoId: 'IntVert0003',
              title: 'Consistent Hashing Quick Explanation',
              description: 'Vertical oEmbed dimensions.',
              channelId: 'ch-short3',
              channelTitle: 'CloudShorts',
              thumbnailUrl: 'https://i.ytimg.com/vi/IntVert0003/hqdefault.jpg',
              durationSeconds: 58,
              language: 'en' as const,
              publishedAt: '2026-05-03T00:00:00.000Z',
              viewCount: 22_000,
              embeddable: true,
              externalUrl: 'https://www.youtube.com/watch?v=IntVert0003',
              isVertical: true,
              width: 113,
              height: 200,
              cachedAt: '2026-12-01T00:00:00.000Z',
            },
          ],
          oembedVerifiedCount: 2,
          oembedRejectedCount: 0,
          fallbackUsed: false,
          errorCode: null,
        };
      },
      async searchWithEscalation(req: {
        query: string;
        preferShorts?: boolean;
        strictShortsOnly?: boolean;
        language?: string;
        limit?: number;
      }) {
        const res = await this.search(req);
        return {
          videos: res.videos,
          source: 'innertube' as const,
          status: res.status,
          tiersAttempted: 1,
          attemptedQueries: [req.query],
          healthSnapshot: {
            innertube: { state: 'closed', consecutiveFailures: 0, openUntil: null },
            invidious: { state: 'closed', consecutiveFailures: 0, openUntil: null },
          },
        };
      },
    };

    const adapter = new YouTubeDataApiAdapter(memStore, () => [], {
      discoveryMode: 'zero_cost_first',
      zeroCostEngine: fakeZeroCostEngine as never,
    });

    // 1. Strict INTEREST_MODE discovery
    const interestResult = await adapter.discoverByQueries(
      [{ query: 'distributed systems', language: 'en', conceptTarget: 'distributed systems' }],
      { maxDurationSeconds: 120, preferShorts: true, strictVerticalShorts: true },
    );

    assert.ok(requestedQueries.length >= 2, 'Should rotate/broaden Shorts query when initial query yields < 3 vertical Shorts');
    assert.ok(
      requestedQueries.every((r) => r.preferShorts === true && r.strictShortsOnly === true && /shorts/i.test(r.query)),
      'All INTEREST_MODE discovery calls must enforce preferShorts=true, strictShortsOnly=true, and Shorts query bias',
    );
    assert.deepEqual(
      interestResult.candidates.map((c) => c.video.externalVideoId),
      ['IntVert0001', 'IntVert0002', 'IntVert0003'],
      'Horizontal video IntHoriz999 must be rejected while rotated vertical Shorts are included',
    );
    assert.ok(interestResult.candidates.every((c) => c.video.isVertical === true));

    // 2. DOCUMENT_MODE discovery with the same base query must NOT reuse the strict :vertical cache and must allow horizontal videos
    const docResult = await adapter.discoverByQueries(
      [{ query: 'distributed systems #shorts', language: 'en', conceptTarget: 'distributed systems' }],
      { maxDurationSeconds: 180, strictVerticalShorts: false },
    );
    assert.ok(
      docResult.candidates.some((c) => c.video.externalVideoId === 'DocHoriz001' && c.video.isVertical === false),
      'DOCUMENT_MODE discovery must stay cache-isolated from strict vertical mode and allow horizontal educational videos',
    );
  } finally {
    memStore.close();
  }
});

test('discoverByQueries enforces Arabic multi-signal gate, rotates Arabic hybrid queries, and partitions cache by (language, specialization, difficulty, duration)', async () => {
  const memStore = new EduScrollStore(':memory:');
  try {
    const requestedCalls: Array<{ query: string; language?: string; languageMode?: string }> = [];
    let callCounter = 0;

    const fakeZeroCostEngine = {
      async search(req: {
        query: string;
        language?: string;
        languageMode?: string;
        preferShorts?: boolean;
        strictShortsOnly?: boolean;
      }) {
        requestedCalls.push({
          query: req.query,
          language: req.language,
          languageMode: req.languageMode,
        });
        callCounter += 1;

        if (callCounter === 1) {
          // Initial query returns 1 pure English Short (must be rejected) + 1 horizontal Arabic video (must be rejected)
          return {
            status: 'ok' as const,
            source: 'innertube' as const,
            videos: [
              {
                id: 'yt:EnOnlySh001',
                provider: 'YOUTUBE' as const,
                externalVideoId: 'EnOnlySh001',
                title: 'System Design Explained #shorts',
                description: 'Pure English tutorial',
                channelId: 'ch-en',
                channelTitle: 'English Dev',
                thumbnailUrl: 'https://i.ytimg.com/vi/EnOnlySh001/hqdefault.jpg',
                durationSeconds: 45,
                language: 'en' as const,
                publishedAt: '2026-06-01T00:00:00.000Z',
                viewCount: 25_000,
                embeddable: true,
                externalUrl: 'https://www.youtube.com/shorts/EnOnlySh001',
                isVertical: true,
                width: 113,
                height: 200,
                cachedAt: '2026-12-08T00:00:00.000Z',
              },
              {
                id: 'yt:ArHoriz0002',
                provider: 'YOUTUBE' as const,
                externalVideoId: 'ArHoriz0002',
                title: 'شرح System Design كامل',
                description: 'محاضرة أفقية',
                channelId: 'ch-ar-h',
                channelTitle: 'برمجة بالعربي',
                thumbnailUrl: 'https://i.ytimg.com/vi/ArHoriz0002/hqdefault.jpg',
                durationSeconds: 55,
                language: 'ar' as const,
                publishedAt: '2026-06-01T00:00:00.000Z',
                viewCount: 30_000,
                embeddable: true,
                externalUrl: 'https://www.youtube.com/watch?v=ArHoriz0002',
                isVertical: false,
                width: 200,
                height: 113,
                cachedAt: '2026-12-08T00:00:00.000Z',
              },
            ],
            healthSnapshot: {},
          };
        }

        // Rotated hybrid Arabic query returns valid multi-signal Arabic vertical Shorts
        return {
          status: 'ok' as const,
          source: 'innertube' as const,
          videos: [
            {
              id: `yt:ArVertA000${callCounter}`,
              provider: 'YOUTUBE' as const,
              externalVideoId: `ArVertA000${callCounter}`,
              title: 'شرح System Design في دقيقة #shorts',
              description: 'مقدمة سريعة #برمجة',
              channelId: 'ch-ar-1',
              channelTitle: 'أكاديمية البرمجة',
              thumbnailUrl: 'https://i.ytimg.com/vi/ArVertA0002/hqdefault.jpg',
              durationSeconds: 50,
              language: 'ar' as const,
              publishedAt: '2026-06-05T00:00:00.000Z',
              viewCount: 40_000,
              embeddable: true,
              externalUrl: `https://www.youtube.com/shorts/ArVertA000${callCounter}`,
              isVertical: true,
              width: 113,
              height: 200,
              cachedAt: '2026-12-08T00:00:00.000Z',
            },
            {
              id: `yt:ArVertB000${callCounter}`,
              provider: 'YOUTUBE' as const,
              externalVideoId: `ArVertB000${callCounter}`,
              title: 'Load Balancer Basics #shorts',
              description: 'شرح سريع بالعربي #بالعربي #هندسة_برمجيات',
              channelId: 'ch-ar-2',
              channelTitle: 'Codezilla',
              thumbnailUrl: 'https://i.ytimg.com/vi/ArVertB0002/hqdefault.jpg',
              durationSeconds: 52,
              language: 'en' as const,
              publishedAt: '2026-06-06T00:00:00.000Z',
              viewCount: 38_000,
              embeddable: true,
              externalUrl: `https://www.youtube.com/shorts/ArVertB000${callCounter}`,
              isVertical: true,
              width: 113,
              height: 200,
              cachedAt: '2026-12-08T00:00:00.000Z',
            },
          ],
          healthSnapshot: {},
        };
      },
    };

    const adapter = new YouTubeDataApiAdapter(memStore, () => [], {
      discoveryMode: 'zero_cost_first',
      zeroCostEngine: fakeZeroCostEngine as never,
    });

    // 1. Verify cache key suffix changes whenever any of (language, specialization, difficulty, duration) changes
    const baseSuffix = buildPreferenceDiscoveryCacheSuffix({
      languageMode: 'ar',
      specialization: 'Software Engineering',
      difficulty: 'BEGINNER',
      maxDurationSeconds: 60,
    });
    assert.notEqual(
      baseSuffix,
      buildPreferenceDiscoveryCacheSuffix({
        languageMode: 'en',
        specialization: 'Software Engineering',
        difficulty: 'BEGINNER',
        maxDurationSeconds: 60,
      }),
    );
    assert.notEqual(
      baseSuffix,
      buildPreferenceDiscoveryCacheSuffix({
        languageMode: 'ar',
        specialization: 'Data Science',
        difficulty: 'BEGINNER',
        maxDurationSeconds: 60,
      }),
    );
    assert.notEqual(
      baseSuffix,
      buildPreferenceDiscoveryCacheSuffix({
        languageMode: 'ar',
        specialization: 'Software Engineering',
        difficulty: 'ADVANCED',
        maxDurationSeconds: 60,
      }),
    );
    assert.notEqual(
      baseSuffix,
      buildPreferenceDiscoveryCacheSuffix({
        languageMode: 'ar',
        specialization: 'Software Engineering',
        difficulty: 'BEGINNER',
        maxDurationSeconds: 90,
      }),
    );

    // 2. Run strict vertical Arabic discovery -> rotates to hybrid Arabic Shorts queries and rejects English/horizontal
    const arPrefCtx = {
      languageMode: 'ar' as const,
      specialization: 'Software Engineering',
      difficulty: 'BEGINNER' as const,
      maxDurationSeconds: 60,
    };
    const res1 = await adapter.discoverByQueries(
      [{ query: 'ما هو System Design #shorts', language: 'ar', conceptTarget: 'System Design' }],
      {
        maxDurationSeconds: 60,
        preferredLanguage: 'ar',
        languageMode: 'ar',
        preferenceContext: arPrefCtx,
        preferShorts: true,
        strictVerticalShorts: true,
        maxNetworkCalls: 3,
      },
    );

    assert.ok(requestedCalls.length >= 2, 'Should rotate to additional hybrid Arabic queries when first query yields 0 valid Arabic Shorts');
    assert.ok(
      requestedCalls.every((c) => c.language === 'ar' && /[\u0600-\u06FF]/.test(c.query)),
      'All rotated queries in ar mode must remain Arabic hybrid queries',
    );
    assert.ok(res1.candidates.length >= 2);
    assert.equal(
      res1.candidates.some((c) => c.video.externalVideoId === 'EnOnlySh001' || c.video.externalVideoId === 'ArHoriz0002'),
      false,
      'Must reject both purely English Short and horizontal Arabic video',
    );
    assert.ok(
      res1.candidates.some((c) => c.video.externalVideoId.startsWith('ArVertB')),
      'English-titled Short with Arabic hashtags and whitelisted Arabic creator must be accepted in ar mode',
    );

    // 3. Changing difficulty in preferenceContext must trigger a fresh discovery call (cache miss)
    const callsBeforeDiffChange = requestedCalls.length;
    await adapter.discoverByQueries(
      [{ query: 'شرح Microservices بالعربي #shorts', language: 'ar', conceptTarget: 'Microservices' }],
      {
        maxDurationSeconds: 60,
        preferredLanguage: 'ar',
        languageMode: 'ar',
        preferenceContext: { ...arPrefCtx, difficulty: 'BEGINNER' },
        preferShorts: true,
        strictVerticalShorts: true,
        maxNetworkCalls: 2,
      },
    );
    const callsAfterWarmup = requestedCalls.length;
    assert.ok(callsAfterWarmup > callsBeforeDiffChange, 'Cold query should invoke upstream discovery');

    // Identical preference tuple -> cache hit (0 new upstream calls)
    await adapter.discoverByQueries(
      [{ query: 'شرح Microservices بالعربي #shorts', language: 'ar', conceptTarget: 'Microservices' }],
      {
        maxDurationSeconds: 60,
        preferredLanguage: 'ar',
        languageMode: 'ar',
        preferenceContext: { ...arPrefCtx, difficulty: 'BEGINNER' },
        preferShorts: true,
        strictVerticalShorts: true,
        maxNetworkCalls: 2,
      },
    );
    assert.equal(requestedCalls.length, callsAfterWarmup, 'Identical preference tuple should hit discovery cache');

    // Changed difficulty -> cache miss (must invoke upstream discovery)
    await adapter.discoverByQueries(
      [{ query: 'شرح Microservices بالعربي #shorts', language: 'ar', conceptTarget: 'Microservices' }],
      {
        maxDurationSeconds: 60,
        preferredLanguage: 'ar',
        languageMode: 'ar',
        preferenceContext: { ...arPrefCtx, difficulty: 'ADVANCED' },
        preferShorts: true,
        strictVerticalShorts: true,
        maxNetworkCalls: 2,
      },
    );
    assert.ok(
      requestedCalls.length > callsAfterWarmup,
      'Changing difficulty in preferenceContext must miss cache and refresh discovery immediately',
    );
  } finally {
    memStore.close();
  }
});

test('preparedInterestFallbackCache invalidates immediately on preference update and rejects stale preference signatures', async () => {
  const uniqueSuffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const testUser = globalStore.createUser({
    email: `pref-inval-${uniqueSuffix}@example.com`,
    passwordHash: 'test-hash-not-real',
    passwordSalt: 'test-salt-not-real',
    displayName: 'Preference Test Learner',
    preferredLocale: 'ar',
  });
  const userId = testUser.id;
  const arPrefs = globalStore.upsertUserPreferences(userId, {
    academicSpecialization: 'Software Engineering',
    selectedInterests: ['System Design'],
    contentPreferences: {
      preferredLanguages: ['ar'],
      preferredDifficulty: 'BEGINNER',
      maxDurationSeconds: 60,
    },
  });

  // Seed two vertical Arabic Shorts into globalStore so prepareInterestFallbackSilently works offline
  globalStore.upsertVideo({
    provider: 'YOUTUBE',
    externalVideoId: 'FallbAr0001',
    title: 'شرح System Design للمبتدئين #shorts',
    description: 'أساسيات تصميم الأنظمة #برمجة',
    channelId: 'ch-fb-ar1',
    channelTitle: 'Elzero Web School',
    thumbnailUrl: 'https://i.ytimg.com/vi/FallbAr0001/hqdefault.jpg',
    durationSeconds: 45,
    language: 'ar',
    publishedAt: '2026-10-01T00:00:00.000Z',
    viewCount: 30_000,
    embeddable: true,
    externalUrl: 'https://www.youtube.com/shorts/FallbAr0001',
    isVertical: true,
    width: 113,
    height: 200,
    cachedAt: '2026-12-08T00:00:00.000Z',
  });
  globalStore.upsertVideo({
    provider: 'YOUTUBE',
    externalVideoId: 'FallbAr0002',
    title: 'System Design Caching #shorts',
    description: 'شرح سريع بالعربي #بالعربي',
    channelId: 'ch-fb-ar2',
    channelTitle: 'Codezilla',
    thumbnailUrl: 'https://i.ytimg.com/vi/FallbAr0002/hqdefault.jpg',
    durationSeconds: 50,
    language: 'en',
    publishedAt: '2026-10-02T00:00:00.000Z',
    viewCount: 25_000,
    embeddable: true,
    externalUrl: 'https://www.youtube.com/shorts/FallbAr0002',
    isVertical: true,
    width: 113,
    height: 200,
    cachedAt: '2026-12-08T00:00:00.000Z',
  });
  globalStore.upsertVideo({
    provider: 'YOUTUBE',
    externalVideoId: 'FallbEn0003',
    title: 'Advanced System Design Architecture Scaling #shorts',
    description: 'Deep dive into distributed system design optimization for senior engineers.',
    channelId: 'ch-fb-en1',
    channelTitle: 'ByteByteGo',
    thumbnailUrl: 'https://i.ytimg.com/vi/FallbEn0003/hqdefault.jpg',
    durationSeconds: 45,
    language: 'en',
    defaultAudioLanguage: 'en',
    publishedAt: new Date().toISOString(),
    viewCount: 500_000,
    embeddable: true,
    externalUrl: 'https://www.youtube.com/shorts/FallbEn0003',
    isVertical: true,
    width: 113,
    height: 200,
    cachedAt: new Date().toISOString(),
  });

  invalidatePreparedInterestFallbackCache(userId);
  assert.equal(hasPreparedInterestFallbackCache(userId), false);

  const firstPrepared = await prepareInterestFallbackSilently(userId, new Set(), {
    allowNetwork: false,
  });
  assert.equal(hasPreparedInterestFallbackCache(userId), true);
  assert.ok(firstPrepared.length >= 2);
  assert.equal(
    firstPrepared.some((item) => item.video.externalVideoId === 'FallbEn0003'),
    false,
    'Arabic-only fallback cache must exclude purely English video',
  );

  // Explicit invalidation clears the cache entry immediately
  invalidatePreparedInterestFallbackCache(userId);
  assert.equal(hasPreparedInterestFallbackCache(userId), false);

  // Re-populate, then update preferences to English-only WITHOUT calling invalidate directly:
  // preferenceSignature check must still auto-invalidate stale Arabic cache on next read
  await prepareInterestFallbackSilently(userId, new Set(), { allowNetwork: false });
  assert.equal(hasPreparedInterestFallbackCache(userId), true);

  const enPrefs = globalStore.upsertUserPreferences(userId, {
    contentPreferences: {
      preferredLanguages: ['en'],
      preferredDifficulty: 'ADVANCED',
      maxDurationSeconds: 60,
    },
  });
  assert.notEqual(
    computeInterestPreferenceSignature(arPrefs),
    computeInterestPreferenceSignature(enPrefs),
  );

  const refreshed = await prepareInterestFallbackSilently(userId, new Set(), {
    allowNetwork: false,
  });
  assert.equal(
    refreshed.some((item) => item.video.externalVideoId === 'FallbAr0001'),
    false,
    'Stale Arabic fallback cache must never leak after switching to English-only preferences',
  );
  assert.ok(
    refreshed.some((item) => item.video.externalVideoId === 'FallbEn0003'),
    'Refreshed fallback must serve English-matching vertical Shorts',
  );

  invalidatePreparedInterestFallbackCache(userId);
});




