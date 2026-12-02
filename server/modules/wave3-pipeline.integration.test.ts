import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express, { type NextFunction, type Response } from 'express';
import {
  resolveSubTopicDisplayState,
  type SequentialSessionPlan,
  type SubTopicUnit,
} from '../../src/shared/sequential-curation.ts';
import { EduScrollStore } from '../store.ts';
import type { AppRequest } from './shared.ts';
import { createSessionsRouter, executeSessionPipeline } from './sessions.ts';
import {
  parseConfiguredYouTubeApiKeys,
  YouTubeDataApiAdapter,
} from './video-discovery.ts';

function makeCandidateVideo(id: string, title: string, description: string, duration = 105, lang: 'en' | 'ar' = 'en') {
  return {
    id: `vid_${id}`,
    provider: 'YOUTUBE' as const,
    externalVideoId: id,
    title,
    description,
    channelId: 'ch-fireship',
    channelTitle: lang === 'ar' ? 'Elzero Web School' : 'Fireship',
    thumbnailUrl: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    durationSeconds: duration,
    language: lang,
    publishedAt: '2025-07-01T00:00:00.000Z',
    viewCount: 150_000,
    likeCount: 11_000,
    defaultAudioLanguage: lang,
    embeddable: true,
    externalUrl: `https://www.youtube.com/watch?v=${id}`,
    cachedAt: '2026-11-30T00:00:00.000Z',
  };
}

function makeSubTopic(pageNumber: number, orderIndex: number, title: string): SubTopicUnit {
  return {
    unitId: `p${pageNumber}_u${orderIndex}`,
    pageNumber,
    orderIndex,
    title,
    conceptSummary: `${title} explains the core computer science principle step by step with concrete examples.`,
    keywordsPrimary: [title],
    keywordsEnglish: [title],
    searchQueries: {
      en: [`${title} explained simply #shorts`, `${title} in 100 seconds`],
      ar: [`شرح ${title} في دقيقة`],
    },
  };
}

test('Wave 3 Integration: executeSessionPipeline emits progressive Searching snapshot after Stage 2 and preserves failed/empty slots in sequential order', async () => {
  const memStore = new EduScrollStore(':memory:');
  try {
    const user = memStore.createUser({
      email: 'wave3@example.com',
      displayName: 'Wave 3 Tester',
      preferredLocale: 'en',
      passwordHash: 'hash',
      passwordSalt: 'salt',
    });
    const { session } = memStore.createSourceAndSession({
      userId: user.id,
      sourceType: 'PDF',
      title: 'Algorithms Lecture',
      originalUrl: null,
      contentHash: 'wave3-hash-1',
      extractedText:
        'Binary Search operates on a sorted array in O(log n).\n\nMerge Sort divides arrays recursively in O(n log n).\n\nRed-Black Tree balancing keeps height logarithmic.',
      pages: [
        'Page 1 introduces Binary Search on a sorted array and Merge Sort recursive divide-and-conquer.',
        'Page 2 covers Red-Black Tree double-black balancing rules in detail.',
      ],
      extractedCharCount: 180,
      pageCount: 2,
      detectedLanguage: 'en',
      curationConfig: {
        targetLanguages: ['en'],
        maxDurationSeconds: 180,
        minAccuracyThreshold: 80,
      },
    });

    const p1u1 = makeSubTopic(1, 1, 'Binary Search');
    const p1u2 = makeSubTopic(1, 2, 'Merge Sort');
    const p2u1 = makeSubTopic(2, 1, 'Red-Black Tree');

    const snapshots: SequentialSessionPlan[] = [];

    await executeSessionPipeline(
      session.id,
      {
        onProgress: (plan) => {
          snapshots.push(JSON.parse(JSON.stringify(plan)) as SequentialSessionPlan);
        },
      },
      {
        dbStore: memStore,
        aiProvider: {
          analyzePagesSequentially: async () => ({
            summary: 'Covers Binary Search, Merge Sort, and Red-Black Tree balancing.',
            difficulty: 'INTERMEDIATE',
            pages: [
              { pageNumber: 1, mainTopics: ['Divide and Conquer'], subTopics: [p1u1, p1u2] },
              { pageNumber: 2, mainTopics: ['Balanced Trees'], subTopics: [p2u1] },
            ],
            pageDiagnostics: [
              { pageNumber: 1, status: 'EXTRACTED', charCount: 90, subTopicCount: 2 },
              { pageNumber: 2, status: 'EXTRACTED', charCount: 90, subTopicCount: 1 },
            ],
          }),
        },
        discoveryProvider: {
          getAggregateQuotaStatus: () => ({
            providerConfigured: true,
            mode: 'NORMAL',
            usedUnits: 100,
            dailyLimit: 10_000,
            keyCount: 1,
          }),
          invalidateSubTopicDurationCache: () => 0,
          discoverMoreForAnalysis: async () => ({
            providerConfigured: true,
            candidates: [],
            quotaMode: 'NORMAL',
            usedUnits: 100,
            dailyLimit: 10_000,
            hasMore: false,
            nextPage: 2,
          }),
          discoverForSubTopicLanguage: async (input) => {
            if (input.subTopic.unitId === 'p1_u1') {
              const video = memStore.upsertVideo(
                makeCandidateVideo(
                  'BinSearch01',
                  'Binary Search Explained in 100 Seconds',
                  'Binary search halves a sorted array for O(log n) lookup with concrete examples.',
                ),
              );
              return {
                providerConfigured: true,
                candidates: [{ video, likeCount: 11_000, defaultAudioLanguage: 'en' }],
                fromCache: false,
                earlyStopped: true,
                retrievalStatus: 'OK',
                networkCallsMade: 1,
                quotaMode: 'NORMAL',
                usedUnits: 101,
                dailyLimit: 10_000,
              };
            }
            if (input.subTopic.unitId === 'p1_u2') {
              return {
                providerConfigured: true,
                candidates: [],
                fromCache: false,
                earlyStopped: false,
                retrievalStatus: 'QUOTA_EXHAUSTED',
                networkCallsMade: 1,
                quotaMode: 'CACHE_ONLY',
                usedUnits: 10_000,
                dailyLimit: 10_000,
              };
            }
            return {
              providerConfigured: true,
              candidates: [],
              fromCache: false,
              earlyStopped: false,
              retrievalStatus: 'EMPTY_RESULTS',
              networkCallsMade: 1,
              quotaMode: 'NORMAL',
              usedUnits: 10_000,
              dailyLimit: 10_000,
            };
          },
        },
      },
    );

    // Expect: 1 initial Searching snapshot + 3 per-unit progressive updates = 4 snapshots
    assert.equal(snapshots.length, 4);
    assert.deepEqual(
      snapshots[0]!.items.map((item) => resolveSubTopicDisplayState(item)),
      ['Searching', 'Searching', 'Searching'],
      'Initial progressive plan right after AI analysis must show Searching across all units',
    );
    assert.deepEqual(
      snapshots[1]!.items.map((item) => resolveSubTopicDisplayState(item)),
      ['VideoAvailable', 'Searching', 'Searching'],
      'Progressive snapshot after unit 1 resolves VideoAvailable immediately while remaining units search',
    );

    const finalSession = memStore.getSessionById(session.id)!;
    assert.equal(finalSession.status, 'READY');
    assert.ok(finalSession.sequentialPlan);
    assert.deepEqual(
      finalSession.sequentialPlan.items.map((i) => `${i.pageNumber}:${i.orderIndex}:${i.unitId}`),
      ['1:1:p1_u1', '1:2:p1_u2', '2:1:p2_u1'],
    );
    assert.deepEqual(
      finalSession.sequentialPlan.items.map((item) => resolveSubTopicDisplayState(item)),
      ['VideoAvailable', 'SearchFailed', 'NoSuitableVideo'],
    );
    assert.equal(finalSession.degradedReason, null);
    if (finalSession.sequentialPlan.items[1]?.kind === 'CONCEPT_FALLBACK_CARD') {
      assert.equal(finalSession.sequentialPlan.items[1].failureCategory, 'QUOTA_EXHAUSTED');
    }
  } finally {
    memStore.close();
  }
});

test('Wave 3 Integration: single-concept fallback HTTP endpoints (EXPAND_DURATION_300 & RETRY_LANGUAGE) reuse extracted sub-topic and isolate cache & sequence', async () => {
  const memStore = new EduScrollStore(':memory:');
  let aiInvocations = 0;

  // Real YouTubeDataApiAdapter backed by deterministic mock fetch returning 4-min video only when shortDurationOnly=false (300s)
  const mockFetch = (async (input: string | URL | Request) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
    );
    const q = (url.searchParams.get('q') ?? '').toLowerCase();
    const lang = url.searchParams.get('relevanceLanguage') ?? 'en';
    const hasShortFilter = url.searchParams.has('videoDuration');

    if (url.pathname.endsWith('/search')) {
      if (q.includes('merge sort') && lang === 'en' && !hasShortFilter) {
        return new Response(JSON.stringify({ items: [{ id: { videoId: 'MergeLong3m' } }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (q.includes('merge sort') && lang === 'ar') {
        return new Response(JSON.stringify({ items: [{ id: { videoId: 'MergeAr0001' } }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.pathname.endsWith('/videos')) {
      const id = url.searchParams.get('id') ?? '';
      if (id.includes('MergeLong3m')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'MergeLong3m',
                snippet: {
                  title: 'Merge Sort Explained — Step-by-Step 4 Minute Visual Guide',
                  description: 'Merge Sort core computer science principle step by step with concrete examples.',
                  channelId: 'ch-fireship',
                  channelTitle: 'Fireship',
                  publishedAt: '2025-07-01T00:00:00.000Z',
                  defaultAudioLanguage: 'en',
                  liveBroadcastContent: 'none',
                  thumbnails: { high: { url: 'https://i.ytimg.com/vi/MergeLong3m/hqdefault.jpg' } },
                },
                contentDetails: { duration: 'PT4M10S' }, // 250 seconds (> 180s, <= 300s)
                status: { embeddable: true, privacyStatus: 'public', uploadStatus: 'processed' },
                statistics: { viewCount: '250000', likeCount: '18000' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (id.includes('MergeAr0001')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'MergeAr0001',
                snippet: {
                  title: 'شرح خوارزمية Merge Sort خطوة بخطوة',
                  description: 'شرح خوارزمية Merge Sort في هياكل البيانات بأسلوب مبسط مع أمثلة.',
                  channelId: 'ch-elzero',
                  channelTitle: 'Elzero Web School',
                  publishedAt: '2025-07-01T00:00:00.000Z',
                  defaultAudioLanguage: 'ar',
                  liveBroadcastContent: 'none',
                  thumbnails: { high: { url: 'https://i.ytimg.com/vi/MergeAr0001/hqdefault.jpg' } },
                },
                contentDetails: { duration: 'PT2M05S' },
                status: { embeddable: true, privacyStatus: 'public', uploadStatus: 'processed' },
                statistics: { viewCount: '90000', likeCount: '5000' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
    }

    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const adapter = new YouTubeDataApiAdapter(
    memStore,
    () => parseConfiguredYouTubeApiKeys({ YOUTUBE_API_KEY: 'TEST_WAVE3_KEY' }),
    { fetchImpl: mockFetch, minRequestIntervalMs: 0, retryBaseDelayMs: 0 },
  );

  const user = memStore.createUser({
    email: 'fallback-http@example.com',
    displayName: 'Fallback Tester',
    preferredLocale: 'en',
    passwordHash: 'hash',
    passwordSalt: 'salt',
  });
  const { session } = memStore.createSourceAndSession({
    userId: user.id,
    sourceType: 'PDF',
    title: 'Sorting & Searching',
    originalUrl: null,
    contentHash: 'wave3-http-1',
    extractedText: 'Binary Search and Merge Sort lecture notes.',
    pages: ['Page 1: Binary Search and Merge Sort'],
    extractedCharCount: 44,
    pageCount: 1,
    detectedLanguage: 'en',
    curationConfig: {
      targetLanguages: ['en'],
      maxDurationSeconds: 180,
      minAccuracyThreshold: 80,
    },
  });

  const p1u1 = makeSubTopic(1, 1, 'Binary Search');
  const p1u2 = makeSubTopic(1, 2, 'Merge Sort');
  const binVid = memStore.upsertVideo(
    makeCandidateVideo(
      'BinKeep0001',
      'Binary Search Explained in 100 Seconds',
      'Binary search halves sorted array in O(log n).',
      100,
    ),
  );

  // Run initial pipeline once (Binary Search found, Merge Sort NoSuitableVideo at 180s)
  await executeSessionPipeline(
    session.id,
    {},
    {
      dbStore: memStore,
      aiProvider: {
        analyzePagesSequentially: async () => {
          aiInvocations += 1;
          return {
            summary: 'Sorting and searching fundamentals.',
            difficulty: 'BEGINNER',
            pages: [{ pageNumber: 1, mainTopics: ['Algorithms'], subTopics: [p1u1, p1u2] }],
            pageDiagnostics: [{ pageNumber: 1, status: 'EXTRACTED', charCount: 44, subTopicCount: 2 }],
          };
        },
      },
      discoveryProvider: {
        getAggregateQuotaStatus: () => adapter.getAggregateQuotaStatus(),
        invalidateSubTopicDurationCache: (input) => adapter.invalidateSubTopicDurationCache(input),
        discoverMoreForAnalysis: (input) => adapter.discoverMoreForAnalysis(input),
        discoverForSubTopicLanguage: async (input) => {
          if (input.subTopic.unitId === 'p1_u1') {
            return {
              providerConfigured: true,
              candidates: [{ video: binVid, likeCount: 11_000, defaultAudioLanguage: 'en' }],
              fromCache: false,
              earlyStopped: true,
              retrievalStatus: 'OK',
              networkCallsMade: 1,
              quotaMode: 'NORMAL',
              usedUnits: 1,
              dailyLimit: 10_000,
            };
          }
          return adapter.discoverForSubTopicLanguage(input);
        },
      },
    },
  );

  assert.equal(aiInvocations, 1);

  // Pre-seed cache for p1_u1 (180s) so we can verify EXPAND_DURATION_300 on p1_u2 leaves unrelated cache intact
  memStore.setCachedDiscovery({
    cacheKey: 'seq:v2:en:short:max180:unrelated_concept_keep',
    normalizedQuery: 'keep',
    language: 'en',
    videoIds: [binVid.id],
    ttlMs: 60_000,
  });

  const app = express();
  app.use(express.json());
  const testAuth = (req: AppRequest, _res: Response, next: NextFunction) => {
    req.userId = user.id;
    next();
  };
  app.use('/api/v1', createSessionsRouter({ dbStore: memStore, discoveryProvider: adapter, authMiddleware: testAuth }));

  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;

  try {
    // 1. Expand duration to 300s ONLY for p1_u2 (reuses extracted subTopic -> AI invocations stays 1!)
    const expandRes = await fetch(
      `http://127.0.0.1:${port}/api/v1/sessions/${session.id}/units/p1_u2/fallback-search`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'EXPAND_DURATION_300' }),
      },
    );
    assert.equal(expandRes.status, 200);
    const expandPayload = (await expandRes.json()) as {
      data: {
        upgraded: boolean;
        updatedItem: SequentialSessionPlan['items'][number];
        sequentialPlan: SequentialSessionPlan;
      };
    };

    assert.equal(aiInvocations, 1, 'Fallback search must NEVER re-run Gemini document analysis');
    assert.equal(expandPayload.data.upgraded, true);
    assert.equal(resolveSubTopicDisplayState(expandPayload.data.updatedItem), 'VideoAvailable');
    assert.equal(expandPayload.data.sequentialPlan.items.length, 2);
    assert.deepEqual(
      expandPayload.data.sequentialPlan.items.map((i) => i.unitId),
      ['p1_u1', 'p1_u2'],
      'Sequential positions must remain intact',
    );
    if (expandPayload.data.sequentialPlan.items[0]?.kind === 'VIDEO_REEL') {
      assert.equal(expandPayload.data.sequentialPlan.items[0].primaryVideo.video.externalVideoId, 'BinKeep0001');
    }
    if (expandPayload.data.sequentialPlan.items[1]?.kind === 'VIDEO_REEL') {
      assert.equal(expandPayload.data.sequentialPlan.items[1].primaryVideo.video.externalVideoId, 'MergeLong3m');
    }

    // Verify unrelated cache row was NOT touched
    assert.equal(memStore.getCachedDiscovery('seq:v2:en:short:max180:unrelated_concept_keep')?.length, 1);

    // 2. Targeted RETRY_LANGUAGE ('ar') on p1_u2 attaches Arabic video cleanly without disturbing EN match or p1_u1
    const retryArRes = await fetch(
      `http://127.0.0.1:${port}/api/v1/sessions/${session.id}/units/p1_u2/fallback-search`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'RETRY_LANGUAGE', language: 'ar' }),
      },
    );
    assert.equal(retryArRes.status, 200);
    const retryArPayload = (await retryArRes.json()) as {
      data: {
        upgraded: boolean;
        updatedItem: SequentialSessionPlan['items'][number];
      };
    };
    assert.equal(retryArPayload.data.upgraded, true);
    if (retryArPayload.data.updatedItem.kind === 'VIDEO_REEL') {
      assert.equal(retryArPayload.data.updatedItem.matchedVideosByLang.en?.video.externalVideoId, 'MergeLong3m');
      assert.equal(retryArPayload.data.updatedItem.matchedVideosByLang.ar?.video.externalVideoId, 'MergeAr0001');
    }

    // 3. Verify GET /sessions/:id returns updated plan and /status reflects READY cleanly
    const detailRes = await fetch(`http://127.0.0.1:${port}/api/v1/sessions/${session.id}`);
    assert.equal(detailRes.status, 200);
    const detailPayload = (await detailRes.json()) as {
      data: { session: { sequentialPlan: SequentialSessionPlan; status: string } };
    };
    assert.equal(detailPayload.data.session.status, 'READY');
    assert.equal(detailPayload.data.session.sequentialPlan.items.length, 2);

    const statusRes = await fetch(`http://127.0.0.1:${port}/api/v1/sessions/${session.id}/status`);
    assert.equal(statusRes.status, 200);
    const statusPayload = (await statusRes.json()) as { data: { status: string } };
    assert.equal(statusPayload.data.status, 'READY');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    memStore.close();
  }
});
