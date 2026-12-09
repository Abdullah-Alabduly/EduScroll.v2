import test from 'node:test';
import assert from 'node:assert/strict';
import { EduScrollStore } from '../store.ts';
import type { CanonicalVideo } from '../../src/shared/contracts.ts';
import {
  MultiProviderOrchestrator,
  YouTubeProviderAdapter,
  type IVideoProvider,
  type NormalizedVideoCandidate,
} from '../../src/services/videoProviders/index.ts';
import {
  parseConfiguredYouTubeApiKeys,
  YouTubeDataApiAdapter,
} from './video-discovery.ts';
import {
  buildYouTubeEscalationTiers,
  CircuitBreaker,
  DEFAULT_INVIDIOUS_INSTANCES,
  DEFAULT_INVIDIOUS_TIMEOUT_MS,
  DEFAULT_MAX_INSTANCES_PER_SEARCH,
  InnerTubeProvider,
  InvidiousProvider,
  REGISTRY_FETCH_TIMEOUT_MS,
  SerialJitterQueue,
  YouTubeOEmbedVerifier,
  ZeroCostYouTubeEngine,
  type InnerTubeClientLike,
} from './zero-cost-youtube/index.ts';

function makeMockInnerTubeNode(overrides: {
  id: string;
  title: string;
  description?: string;
  channelId?: string;
  channelName?: string;
  seconds?: number;
  views?: string;
}) {
  return {
    type: 'Video',
    video_id: overrides.id,
    title: { toString: () => overrides.title },
    description_snippet: {
      toString: () => overrides.description ?? 'Concise educational explanation.',
    },
    author: {
      id: overrides.channelId ?? 'UC-EDU-001',
      name: overrides.channelName ?? 'Fireship',
    },
    duration: { seconds: overrides.seconds ?? 110, text: '1:50' },
    view_count: { toString: () => overrides.views ?? '125K views' },
    published: { toString: () => '3 months ago' },
    thumbnails: [{ url: `https://i.ytimg.com/vi/${overrides.id}/hqdefault.jpg`, width: 480 }],
    is_live: false,
    is_upcoming: false,
  };
}

function makeMockInvidiousItem(overrides: {
  videoId: string;
  title: string;
  description?: string;
  author?: string;
  authorId?: string;
  lengthSeconds?: number;
}) {
  return {
    type: 'video',
    videoId: overrides.videoId,
    title: overrides.title,
    description: overrides.description ?? 'Invidious verified technical tutorial.',
    author: overrides.author ?? '3Blue1Brown',
    authorId: overrides.authorId ?? 'UC-3B1B',
    lengthSeconds: overrides.lengthSeconds ?? 125,
    viewCount: 84000,
    published: 1735689600,
    liveNow: false,
    isUpcoming: false,
    videoThumbnails: [
      { quality: 'high', url: `https://i.ytimg.com/vi/${overrides.videoId}/hqdefault.jpg`, width: 480 },
    ],
  };
}

function makeAlwaysOkOEmbedFetch(): typeof fetch {
  return (async (input: string | URL | Request) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const match = urlStr.match(/v%3D([a-zA-Z0-9_-]{11})|v=([a-zA-Z0-9_-]{11})/);
    const videoId = match?.[1] ?? match?.[2] ?? 'dQw4w9WgXcQ';
    return new Response(
      JSON.stringify({
        title: `Verified ${videoId}`,
        author_name: 'Fireship',
        thumbnail_url: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;
}

test('SerialJitterQueue executes tasks strictly serially with bounded jitter between calls', async () => {
  const recordedDelays: number[] = [];
  let inFlight = 0;
  let peakInFlight = 0;

  const queue = new SerialJitterQueue({
    minDelayMs: 800,
    maxDelayMs: 1500,
    randomFn: () => 0.5, // deterministic midpoint = 1150ms
    sleepFn: async (ms) => {
      recordedDelays.push(ms);
    },
  });

  const order: number[] = [];
  await Promise.all(
    [1, 2, 3].map((idx) =>
      queue.enqueue(async () => {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 10));
        order.push(idx);
        inFlight -= 1;
        return idx;
      }),
    ),
  );

  assert.equal(peakInFlight, 1, 'Queue must never run concurrent InnerTube bursts');
  assert.deepEqual(order, [1, 2, 3]);
  assert.deepEqual(recordedDelays, [1150, 1150], 'Consecutive calls must observe randomized jitter');
});

test('ZeroCostYouTubeEngine coalesces 3 concurrent identical queries into a single upstream call', async () => {
  let innerTubeSearchCalls = 0;

  const mockClient: InnerTubeClientLike = {
    async search() {
      innerTubeSearchCalls += 1;
      await new Promise((r) => setTimeout(r, 25));
      return {
        videos: [
          makeMockInnerTubeNode({
            id: 'DedupVid001',
            title: 'ASP.NET Core Routing Explained in 100 Seconds',
            seconds: 105,
          }),
        ],
      };
    },
  };

  const innertube = new InnerTubeProvider({
    clientFactory: async () => mockClient,
    queue: new SerialJitterQueue({ minDelayMs: 0, maxDelayMs: 0 }),
  });

  const invidious = new InvidiousProvider({
    instances: ['https://inv-a.example.org'],
    enableRemoteRefresh: false,
    fetchImpl: (async () => {
      throw new Error('Invidious must not be called when InnerTube succeeds');
    }) as typeof fetch,
  });

  const oembedVerifier = new YouTubeOEmbedVerifier({
    fetchImpl: makeAlwaysOkOEmbedFetch(),
  });

  const engine = new ZeroCostYouTubeEngine({ innertube, invidious, oembedVerifier });

  const [r1, r2, r3] = await Promise.all([
    engine.search({ query: 'ASP.NET Core Routing', language: 'en', limit: 6, preferShorts: true }),
    engine.search({ query: '  asp.net   core routing ', language: 'en', limit: 6, preferShorts: true }),
    engine.search({ query: 'ASP.NET Core Routing', language: 'en', limit: 6, preferShorts: true }),
  ]);

  assert.equal(innerTubeSearchCalls, 1, '3 concurrent identical queries must trigger only 1 upstream call');
  assert.equal(r1.status, 'ok');
  assert.equal(r1.source, 'innertube');
  assert.equal(r2.videos[0]?.externalVideoId, 'DedupVid001');
  assert.equal(r3.videos[0]?.externalVideoId, 'DedupVid001');
});

test('InnerTube 429/bot-check trips 15m circuit breaker and immediately fails over to InvidiousProvider', async () => {
  let innerTubeCalls = 0;
  let invidiousCalls = 0;

  const mockClient: InnerTubeClientLike = {
    async search() {
      innerTubeCalls += 1;
      throw Object.assign(new Error('HTTP 429 Too Many Requests: Sign in to confirm you are not a bot'), {
        status: 429,
      });
    },
  };

  const innertube = new InnerTubeProvider({
    clientFactory: async () => mockClient,
    queue: new SerialJitterQueue({ minDelayMs: 0, maxDelayMs: 0 }),
    circuitBreaker: new CircuitBreaker({ cooldownMs: 15 * 60 * 1000 }),
  });

  const invidious = new InvidiousProvider({
    instances: ['https://inv-primary.example.org'],
    enableRemoteRefresh: false,
    fetchImpl: (async () => {
      invidiousCalls += 1;
      return new Response(
        JSON.stringify([
          makeMockInvidiousItem({
            videoId: 'InvidFail01',
            title: 'Binary Search Visualized in 2 Minutes',
            lengthSeconds: 120,
          }),
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch,
  });

  const engine = new ZeroCostYouTubeEngine({
    innertube,
    invidious,
    oembedVerifier: new YouTubeOEmbedVerifier({ fetchImpl: makeAlwaysOkOEmbedFetch() }),
  });

  // First query: InnerTube throws 429 -> circuit opens -> fails over to Invidious
  const first = await engine.search({ query: 'Binary Search', language: 'en', limit: 5 });
  assert.equal(first.status, 'ok');
  assert.equal(first.source, 'invidious');
  assert.equal(first.videos[0]?.externalVideoId, 'InvidFail01');
  assert.equal(innertube.isCircuitOpen(), true, 'InnerTube circuit breaker must open on 429/bot-check');
  assert.equal(innerTubeCalls, 1);
  assert.equal(invidiousCalls, 1);

  // Second query: InnerTube circuit is already open -> bypasses InnerTube directly to Invidious
  const second = await engine.search({ query: 'Merge Sort', language: 'en', limit: 5 });
  assert.equal(second.status, 'ok');
  assert.equal(second.source, 'invidious');
  assert.equal(innerTubeCalls, 1, 'Open circuit must skip InnerTube completely');
  assert.equal(invidiousCalls, 2);

  // Also verify SIMULATE_INNERTUBE_BLOCK test hook trips circuit immediately without calling client
  let hookClientCalled = false;
  const hookedInnerTube = new InnerTubeProvider({
    env: { SIMULATE_INNERTUBE_BLOCK: 'true' },
    clientFactory: async () => {
      hookClientCalled = true;
      return mockClient;
    },
    queue: new SerialJitterQueue({ minDelayMs: 0, maxDelayMs: 0 }),
  });
  const hookRes = await hookedInnerTube.search('Dijkstra', { language: 'en', limit: 5 });
  assert.equal(hookRes.status, 'blocked');
  assert.equal(hookRes.errorReason, 'SIMULATED_429_BLOCK');
  assert.equal(hookedInnerTube.isCircuitOpen(), true);
  assert.equal(hookClientCalled, false);
});

test('InvidiousProvider per-instance circuit breaker rotates past failing/timed-out instances to healthy instance', async () => {
  const attemptedUrls: string[] = [];

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    attemptedUrls.push(urlStr);

    if (urlStr.startsWith('https://inv-timeout.example.org')) {
      // Simulate slow/hanging instance aborted by 3s (120ms in test) timeout
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('INVIDIOUS_TIMEOUT')));
      });
    }

    if (urlStr.startsWith('https://inv-503.example.org')) {
      return new Response('Service Unavailable', { status: 503 });
    }

    return new Response(
      JSON.stringify([
        makeMockInvidiousItem({
          videoId: 'HealthyInv1',
          title: 'TCP vs UDP in 90 Seconds',
          lengthSeconds: 90,
        }),
      ]),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;

  const invidious = new InvidiousProvider({
    instances: [
      'https://inv-timeout.example.org',
      'https://inv-503.example.org',
      'https://inv-healthy.example.org',
    ],
    timeoutMs: 120,
    cooldownMs: 15 * 60 * 1000,
    enableRemoteRefresh: false,
    fetchImpl: mockFetch,
  });

  // Default cap is 2 healthy instances per search: Call 1 tries timeout + 503, trips both, and stops cleanly
  const first = await invidious.search('TCP vs UDP', { language: 'en', limit: 5 });
  assert.equal(first.status, 'blocked');
  assert.deepEqual(first.attemptedInstances, [
    'https://inv-timeout.example.org',
    'https://inv-503.example.org',
  ]);

  const health = invidious.getHealthSnapshot();
  assert.equal(health.healthyInstances, 1);
  assert.equal(health.circuits['https://inv-timeout.example.org']?.open, true);
  assert.equal(health.circuits['https://inv-503.example.org']?.open, true);
  assert.equal(health.circuits['https://inv-healthy.example.org']?.open, false);

  // Subsequent search skips both tripped instances and immediately succeeds on inv-healthy
  const second = await invidious.search('HTTP/2 Multiplexing', { language: 'en', limit: 5 });
  assert.equal(second.status, 'ok');
  assert.equal(second.instanceUsed, 'https://inv-healthy.example.org');
  assert.equal(second.videos[0]?.externalVideoId, 'HealthyInv1');
  assert.deepEqual(second.attemptedInstances, ['https://inv-healthy.example.org']);
});

test('YouTubeOEmbedVerifier drops 401/404 non-embeddable videos, enriches missing metadata, and fails open on timeout', async () => {
  let fetchCalls = 0;

  const baseVideo = (id: string, overrides?: Partial<CanonicalVideo>): CanonicalVideo => ({
    id: `yt:${id}`,
    provider: 'YOUTUBE',
    externalVideoId: id,
    title: overrides?.title ?? `Title ${id}`,
    description: 'Short lesson',
    channelId: 'ch-1',
    channelTitle: overrides?.channelTitle ?? 'EduChannel',
    thumbnailUrl: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    durationSeconds: 95,
    language: 'en',
    publishedAt: '2026-01-01T00:00:00.000Z',
    viewCount: 1000,
    embeddable: true,
    externalUrl: `https://www.youtube.com/watch?v=${id}`,
    embedUrl: `https://www.youtube-nocookie.com/embed/${id}`,
    cachedAt: '2026-01-01T00:00:00.000Z',
  });

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    fetchCalls += 1;
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (urlStr.includes('NoEmbed401A')) {
      return new Response('Unauthorized', { status: 401 });
    }
    if (urlStr.includes('Deleted404B')) {
      return new Response('Not Found', { status: 404 });
    }
    if (urlStr.includes('SlowTime00C')) {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('OEMBED_TIMEOUT')));
      });
    }
    return new Response(
      JSON.stringify({
        title: 'Enriched oEmbed Title',
        author_name: 'Khan Academy',
        thumbnail_url: 'https://i.ytimg.com/vi/ValidVid00D/hqdefault.jpg',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;

  const verifier = new YouTubeOEmbedVerifier({
    fetchImpl: mockFetch,
    timeoutMs: 100,
    concurrency: 4,
  });

  const candidates: CanonicalVideo[] = [
    baseVideo('NoEmbed401A'),
    baseVideo('Deleted404B'),
    baseVideo('SlowTime00C'),
    baseVideo('ValidVid00D', { title: '', channelTitle: 'YouTube' }),
  ];

  const first = await verifier.verifyBatch(candidates);
  assert.equal(first.droppedCount, 2, '401 and 404 videos must be dropped');
  assert.equal(first.failOpenCount, 1, 'Timed-out video must fail open');
  assert.deepEqual(
    first.verified.map((v) => v.externalVideoId),
    ['SlowTime00C', 'ValidVid00D'],
  );
  assert.equal(first.verified[1]?.title, 'Enriched oEmbed Title');
  assert.equal(first.verified[1]?.channelTitle, 'Khan Academy');
  assert.equal(fetchCalls, 4);

  // Repeat check on cached IDs (NoEmbed401A & ValidVid00D) -> 0 additional network calls
  const cachedRun = await verifier.verifyBatch([baseVideo('NoEmbed401A'), baseVideo('ValidVid00D')]);
  assert.equal(cachedRun.cacheHitCount, 2);
  assert.equal(cachedRun.verified.length, 1);
  assert.equal(fetchCalls, 4);
});

test('End-to-End Integration: YouTubeDataApiAdapter persists via store.upsertVideo, hits SQLite cache on repeat, and fails over to Dailymotion only when both InnerTube and Invidious are blocked', async () => {
  const memStore = new EduScrollStore(':memory:');

  try {
    // --- Part A: Zero-Cost First with NO YOUTUBE_API_KEY configured ---
    let zeroCostCalls = 0;
    const workingEngine = new ZeroCostYouTubeEngine({
      innertube: new InnerTubeProvider({
        clientFactory: async () => ({
          async search() {
            zeroCostCalls += 1;
            return {
              videos: [
                makeMockInnerTubeNode({
                  id: 'PersistYt01',
                  title: 'Hash Tables Explained in 100 Seconds #shorts',
                  description: 'O(1) average lookup with hash functions and collision handling.',
                  channelName: 'Fireship',
                  seconds: 100,
                }),
                makeMockInnerTubeNode({
                  id: 'PersistYt02',
                  title: 'Hash Map Internals Visualized #shorts',
                  description: 'Buckets, probing, and separate chaining explained clearly.',
                  channelName: 'CS Dojo',
                  seconds: 95,
                }),
                makeMockInnerTubeNode({
                  id: 'PersistYt03',
                  title: 'How Hash Tables Work Under the Hood',
                  description: 'Fast key-value lookup complexity and load factor.',
                  channelName: 'NeetCode',
                  seconds: 120,
                }),
              ],
            };
          },
        }),
        queue: new SerialJitterQueue({ minDelayMs: 0, maxDelayMs: 0 }),
      }),
      invidious: new InvidiousProvider({
        instances: ['https://inv-unused.example.org'],
        enableRemoteRefresh: false,
      }),
      oembedVerifier: new YouTubeOEmbedVerifier({ fetchImpl: makeAlwaysOkOEmbedFetch() }),
    });

    const adapter = new YouTubeDataApiAdapter(
      memStore,
      () => [], // ZERO official YouTube API keys!
      {
        discoveryMode: 'zero_cost_first',
        zeroCostEngine: workingEngine,
      },
    );

    assert.equal(adapter.isConfigured(), true, 'isConfigured() must be true when zero-cost engine is enabled');
    assert.equal(adapter.getAggregateQuotaStatus().providerConfigured, true);

    // 1. Cold query -> hits ZeroCostYouTubeEngine (Tier 1 satisfies >= 3 videos) & persists into SQLite videos table
    const cold = await adapter.discoverForContextAnchoredQueries({
      queries: ['Hash Tables explained'],
      language: 'en',
      conceptTarget: 'Hash Tables',
      maxDurationSeconds: 180,
    });
    assert.equal(cold.retrievalStatus, 'OK');
    assert.equal(cold.videos.length, 3);
    assert.equal(cold.videos[0]?.externalVideoId, 'PersistYt01');
    assert.equal(zeroCostCalls, 1);

    // Verify SQLite foreign-key persistence in `videos` table
    const storedRow = memStore.getVideoById(cold.videos[0]!.id);
    assert.ok(storedRow, 'Zero-cost video MUST be persisted via store.upsertVideo in SQLite');
    assert.equal(storedRow?.provider, 'YOUTUBE');
    assert.equal(storedRow?.externalVideoId, 'PersistYt01');

    // 2. Second identical query -> SQLite discovery_query_cache hit (0 upstream calls!)
    const warm = await adapter.discoverForContextAnchoredQueries({
      queries: ['Hash Tables explained'],
      language: 'en',
      conceptTarget: 'Hash Tables',
      maxDurationSeconds: 180,
    });
    assert.equal(warm.retrievalStatus, 'OK');
    assert.equal(warm.networkCallsMade, 0, 'SQLite cache hit must report 0 network calls');
    assert.equal(warm.videos.length, 3);
    assert.equal(warm.videos[0]?.externalVideoId, 'PersistYt01');
    assert.equal(zeroCostCalls, 1, 'Second query must be served from SQLite cache with 0 upstream calls');

    // --- Part B: api_first mode fails over automatically to Zero-Cost Engine on 403 quotaExceeded ---
    let apiFirstZeroCalls = 0;
    const apiFirstAdapter = new YouTubeDataApiAdapter(
      memStore,
      () => parseConfiguredYouTubeApiKeys({ YOUTUBE_API_KEY: 'QUOTA_EXHAUSTED_KEY' }),
      {
        discoveryMode: 'api_first',
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({ error: { code: 403, errors: [{ reason: 'quotaExceeded' }] } }),
            { status: 403, headers: { 'Content-Type': 'application/json' } },
          )) as typeof fetch,
        zeroCostEngine: new ZeroCostYouTubeEngine({
          innertube: new InnerTubeProvider({
            clientFactory: async () => ({
              async search() {
                apiFirstZeroCalls += 1;
                return {
                  videos: [
                    makeMockInnerTubeNode({
                      id: 'ApiFailYt02',
                      title: 'Graph BFS Explained Quickly',
                      seconds: 95,
                    }),
                    makeMockInnerTubeNode({
                      id: 'ApiFailYt03',
                      title: 'Breadth First Search Queue Trace',
                      seconds: 110,
                    }),
                    makeMockInnerTubeNode({
                      id: 'ApiFailYt04',
                      title: 'BFS Shortest Path Unweighted Graph',
                      seconds: 120,
                    }),
                  ],
                };
              },
            }),
            queue: new SerialJitterQueue({ minDelayMs: 0, maxDelayMs: 0 }),
          }),
          invidious: new InvidiousProvider({
            instances: ['https://inv-unused.example.org'],
            enableRemoteRefresh: false,
          }),
          oembedVerifier: new YouTubeOEmbedVerifier({ fetchImpl: makeAlwaysOkOEmbedFetch() }),
        }),
        minRequestIntervalMs: 0,
        retryBaseDelayMs: 0,
      },
    );

    const apiFailoverOut = await apiFirstAdapter.discoverForContextAnchoredQueries({
      queries: ['Graph BFS explained'],
      language: 'en',
      conceptTarget: 'Graph BFS',
      maxDurationSeconds: 180,
    });
    assert.equal(apiFailoverOut.retrievalStatus, 'OK');
    assert.equal(apiFailoverOut.videos[0]?.externalVideoId, 'ApiFailYt02');
    assert.equal(apiFirstZeroCalls, 1);

    // --- Part C: Both InnerTube AND Invidious blocked -> MultiProviderOrchestrator fails over to Dailymotion ---
    const blockedEngine = new ZeroCostYouTubeEngine({
      innertube: new InnerTubeProvider({
        env: { SIMULATE_INNERTUBE_BLOCK: 'true' },
        queue: new SerialJitterQueue({ minDelayMs: 0, maxDelayMs: 0 }),
      }),
      invidious: new InvidiousProvider({
        instances: ['https://inv-down.example.org'],
        enableRemoteRefresh: false,
        fetchImpl: (async () => new Response('Blocked', { status: 429 })) as typeof fetch,
      }),
      oembedVerifier: new YouTubeOEmbedVerifier({ fetchImpl: makeAlwaysOkOEmbedFetch() }),
    });

    const blockedAdapter = new YouTubeDataApiAdapter(
      memStore,
      () => [], // No official API key
      {
        discoveryMode: 'zero_cost_first',
        zeroCostEngine: blockedEngine,
      },
    );

    const youtubeProvider = new YouTubeProviderAdapter(async (req) => {
      const out = await blockedAdapter.discoverForContextAnchoredQueries({
        queries: req.queries ?? [req.query],
        language: req.userTargetLanguage,
        conceptTarget: req.subConceptTitle ?? req.query,
        maxDurationSeconds: req.maxDurationSeconds ?? 180,
      });
      return {
        providerConfigured: out.providerConfigured,
        videos: out.videos,
        retrievalStatus: out.retrievalStatus,
        errorDetail: out.errorDetail,
        httpStatus: out.httpStatus,
      };
    });

    let dailymotionCalls = 0;
    const mockDailymotion: IVideoProvider = {
      id: 'dailymotion',
      displayName: 'Dailymotion',
      async search() {
        dailymotionCalls += 1;
        const dmVideo: NormalizedVideoCandidate = {
          id: 'dm:x8fallback',
          provider: 'DAILYMOTION',
          externalVideoId: 'x8fallback',
          title: 'Dijkstra Shortest Path Explained',
          description: 'Priority queue shortest path algorithm tutorial.',
          channelId: 'dm-ch-1',
          channelTitle: 'CS Academy',
          thumbnailUrl: 'https://s2.dmcdn.net/v/x8fallback/x720',
          durationSeconds: 140,
          language: 'en',
          publishedAt: '2026-01-01T00:00:00.000Z',
          viewCount: 5000,
          embeddable: true,
          externalUrl: 'https://www.dailymotion.com/video/x8fallback',
          embedUrl: 'https://www.dailymotion.com/embed/video/x8fallback',
          cachedAt: '2026-01-01T00:00:00.000Z',
        };
        return { provider: 'dailymotion', videos: [dmVideo], status: 'ok' };
      },
    };

    const orchestrator = new MultiProviderOrchestrator({
      providers: {
        youtube: youtubeProvider,
        dailymotion: mockDailymotion,
      },
      logger: { info: () => {}, warn: () => {} },
    });

    const failoverResult = await orchestrator.discover({
      request: {
        query: 'Dijkstra shortest path',
        queries: ['Dijkstra shortest path'],
        subConceptTitle: 'Dijkstra Algorithm',
        userTargetLanguage: 'en',
        maxDurationSeconds: 180,
      },
    });

    assert.equal(failoverResult.winningProvider, 'dailymotion');
    assert.equal(failoverResult.accepted.length, 1);
    assert.equal(failoverResult.accepted[0]?.externalVideoId, 'x8fallback');
    assert.equal(dailymotionCalls, 1);
    assert.equal(
      orchestrator.isYouTubeQuotaCircuitOpen(),
      true,
      'YouTube circuit breaker must open only after all YouTube paths are blocked',
    );
  } finally {
    memStore.close();
  }
});

test('Stage 4: InvidiousProvider prunes dead defaults, respects INVIDIOUS_INSTANCES priority, and fetches live api.invidious.io registry with 12h cache', async () => {
  const brokenDomains = [
    'invidious.jing.rocks',
    'invidious.privacyredirect.com',
    'iv.datura.network',
    'vid.puffyan.us',
    'yewtu.be',
  ];
  for (const broken of brokenDomains) {
    assert.equal(
      DEFAULT_INVIDIOUS_INSTANCES.some((url) => url.includes(broken)),
      false,
      `Broken domain ${broken} must be pruned from DEFAULT_INVIDIOUS_INSTANCES`,
    );
  }
  assert.equal(DEFAULT_INVIDIOUS_TIMEOUT_MS, 1_800);
  assert.equal(REGISTRY_FETCH_TIMEOUT_MS, 2_000);
  assert.equal(DEFAULT_MAX_INSTANCES_PER_SEARCH, 2);

  // 1. INVIDIOUS_INSTANCES env override takes top priority & sends Accept: application/json
  const seenHeaders: Array<string | null> = [];
  const envProvider = new InvidiousProvider({
    env: { INVIDIOUS_INSTANCES: 'https://custom-inv.example.org, http://insecure.local' },
    fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      seenHeaders.push(headers.get('Accept'));
      const urlStr = String(input);
      assert.ok(urlStr.startsWith('https://custom-inv.example.org/api/v1/search'));
      return new Response(
        JSON.stringify([
          makeMockInvidiousItem({
            videoId: 'EnvCustom01',
            title: 'Custom Invidious Lesson',
            lengthSeconds: 90,
          }),
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch,
  });

  const envRes = await envProvider.search('Binary Search', { language: 'en', limit: 4 });
  assert.equal(envRes.status, 'ok');
  assert.equal(envRes.instanceUsed, 'https://custom-inv.example.org');
  assert.equal(seenHeaders[0], 'application/json');

  // 2. Dynamic registry fetch filters api === true && type === 'https' and caches for 12h
  let registryCalls = 0;
  let fakeNow = 1_750_000_000_000;
  const regProvider = new InvidiousProvider({
    env: {},
    enableRemoteRefresh: true,
    nowFn: () => fakeNow,
    fetchImpl: (async (input: string | URL | Request) => {
      const urlStr = String(input);
      if (urlStr.startsWith('https://api.invidious.io/instances.json')) {
        registryCalls += 1;
        return new Response(
          JSON.stringify([
            ['bad-http', { api: true, type: 'http', uri: 'http://bad.example.org' }],
            ['no-api', { api: false, type: 'https', uri: 'https://noapi.example.org' }],
            ['good-live', { api: true, type: 'https', uri: 'https://live-healthy.example.org' }],
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify([
          makeMockInvidiousItem({
            videoId: 'LiveRegVid1',
            title: 'Live Registry Invidious Clip',
            lengthSeconds: 100,
          }),
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch,
  });

  const r1 = await regProvider.search('Quicksort', { language: 'en', limit: 5 });
  assert.equal(r1.status, 'ok');
  assert.equal(r1.instanceUsed, 'https://live-healthy.example.org');
  assert.equal(registryCalls, 1);

  // Within 12h -> registry is NOT re-fetched
  fakeNow += 6 * 3600 * 1000;
  await regProvider.search('Mergesort', { language: 'en', limit: 5 });
  assert.equal(registryCalls, 1);
});

test('Stage 4: Sticky empty retry escalates Tier 1 -> Tier 2/3 inside InnerTube and NEVER calls Dailymotion/PeerTube', async () => {
  const attemptedInnerTubeCalls: Array<{ query: string; duration?: string }> = [];

  // Verify 4 distinct Arabic escalation tiers including Cross-Lingual Bridge on Tier 4
  const arTiers = buildYouTubeEscalationTiers({
    query: 'شرح التوجيه في ASP.NET Core MVC #shorts',
    subConceptTitle: 'التوجيه في MVC',
    technicalTerms: ['MVC', 'Routing', 'Controller'],
    requiredContextAnchors: ['ASP.NET Core'],
    userTargetLanguage: 'ar',
  });
  assert.equal(arTiers.length, 4);
  assert.equal(arTiers[0]?.preferShorts, true);
  assert.equal(arTiers[1]?.preferShorts, false);
  assert.ok(arTiers[1]?.query.includes('شرح'));
  assert.equal(arTiers[2]?.preferShorts, false);
  assert.ok(arTiers[2]?.query.includes('ASP.NET Core'));
  assert.equal(arTiers[3]?.label, 'cross_lingual_bridge');
  assert.ok(arTiers[3]?.query.includes('شرح بالعربي'));

  const mockClient: InnerTubeClientLike = {
    async search(query, filters) {
      attemptedInnerTubeCalls.push({ query, duration: filters?.duration });
      // Tier 1 returns 0 videos -> Tier 2 returns 1 -> Tier 3 returns 2 more (reaches minDesiredResults = 3!)
      if (attemptedInnerTubeCalls.length === 1) {
        return { videos: [] };
      }
      if (attemptedInnerTubeCalls.length === 2) {
        return {
          videos: [
            makeMockInnerTubeNode({
              id: 'StickyTier2',
              title: 'ASP.NET Core MVC Routing شرح مبسط',
              seconds: 130,
            }),
          ],
        };
      }
      return {
        videos: [
          makeMockInnerTubeNode({
            id: 'StickyT3A01',
            title: 'ASP.NET Core MVC Routing Controller Tutorial',
            seconds: 140,
          }),
          makeMockInnerTubeNode({
            id: 'StickyT3B02',
            title: 'ASP.NET Core Routing Middleware Explained',
            seconds: 115,
          }),
        ],
      };
    },
  };

  let invidiousCalls = 0;
  const engine = new ZeroCostYouTubeEngine({
    innertube: new InnerTubeProvider({
      clientFactory: async () => mockClient,
      queue: new SerialJitterQueue({ minDelayMs: 0, maxDelayMs: 0 }),
    }),
    invidious: new InvidiousProvider({
      instances: ['https://inv-unused.example.org'],
      enableRemoteRefresh: false,
      fetchImpl: (async () => {
        invidiousCalls += 1;
        return new Response('[]', { status: 200 });
      }) as typeof fetch,
    }),
    oembedVerifier: new YouTubeOEmbedVerifier({ fetchImpl: makeAlwaysOkOEmbedFetch() }),
  });

  const memStore = new EduScrollStore(':memory:');
  try {
    const ytDataAdapter = new YouTubeDataApiAdapter(memStore, () => [], {
      discoveryMode: 'zero_cost_first',
      zeroCostEngine: engine,
    });

    const ytProvider = new YouTubeProviderAdapter(async (req) => {
      const out = await ytDataAdapter.discoverForContextAnchoredQueries({
        queries: req.queries ?? [req.query],
        language: req.userTargetLanguage,
        conceptTarget: req.subConceptTitle ?? req.query,
        subConceptTitle: req.subConceptTitle,
        technicalTerms: req.technicalTerms,
        requiredContextAnchors: req.requiredContextAnchors,
        retryPass: req.retryPass,
        excludeVideoIds: req.excludeVideoIds,
        maxDurationSeconds: req.maxDurationSeconds ?? 180,
      });
      return {
        providerConfigured: out.providerConfigured,
        videos: out.videos,
        retrievalStatus: out.retrievalStatus,
        httpStatus: out.httpStatus,
        errorReason: out.errorDetail,
      };
    });

    let dailymotionCalls = 0;
    let peertubeCalls = 0;
    const orchestrator = new MultiProviderOrchestrator({
      logger: { info: () => {}, warn: () => {} },
      providers: {
        youtube: ytProvider,
        dailymotion: {
          id: 'dailymotion',
          displayName: 'Dailymotion',
          async search() {
            dailymotionCalls += 1;
            return { provider: 'dailymotion', status: 'empty', videos: [] };
          },
        },
        peertube: {
          id: 'peertube',
          displayName: 'PeerTube',
          async search() {
            peertubeCalls += 1;
            return { provider: 'peertube', status: 'empty', videos: [] };
          },
        },
      },
    });

    const out = await orchestrator.discover({
      request: {
        query: 'شرح التوجيه في ASP.NET Core MVC #shorts',
        queries: ['شرح التوجيه في ASP.NET Core MVC #shorts'],
        subConceptTitle: 'التوجيه في MVC',
        technicalTerms: ['MVC', 'Routing', 'Controller'],
        requiredContextAnchors: ['ASP.NET Core'],
        userTargetLanguage: 'ar',
        maxDurationSeconds: 180,
      },
    });

    assert.equal(out.winningProvider, 'youtube');
    assert.equal(out.accepted.length, 3, 'Must merge verified videos across Tier 2 and Tier 3');
    assert.equal(attemptedInnerTubeCalls.length, 3, 'Must stop after Tier 3 reached >= 3 videos');
    assert.equal(attemptedInnerTubeCalls[0]?.duration, 'under_three_mins', 'Tier 1 prefers Shorts');
    assert.equal(attemptedInnerTubeCalls[1]?.duration, undefined, 'Tier 2 drops Shorts lock');
    assert.equal(invidiousCalls, 0, 'Healthy InnerTube escalation must not stall on Invidious');
    assert.equal(dailymotionCalls, 0, 'Must never call Dailymotion when YouTube escalation succeeds');
    assert.equal(peertubeCalls, 0, 'Must never call PeerTube when YouTube escalation succeeds');
  } finally {
    memStore.close();
  }
});

test('Stage 4: Sticky quality-gate retry triggers Pass 2 on YouTube with excludeVideoIds and NEVER leaves YouTube when Pass 2 qualifies', async () => {
  const seenPasses: Array<{ retryPass?: number; excludeVideoIds?: string[] }> = [];
  let innerTubeCallIdx = 0;

  const engine = new ZeroCostYouTubeEngine({
    innertube: new InnerTubeProvider({
      clientFactory: async () => ({
        async search() {
          innerTubeCallIdx += 1;
          // Pass 1 returns 3 off-topic videos that all fail qualifyCandidates()
          if (innerTubeCallIdx === 1) {
            return {
              videos: [
                makeMockInnerTubeNode({ id: 'BadPass1Vid', title: 'Laravel PHP Routing Basics', seconds: 90 }),
                makeMockInnerTubeNode({ id: 'BadPass2Vid', title: 'Django URL Routing Intro', seconds: 95 }),
                makeMockInnerTubeNode({ id: 'BadPass3Vid', title: 'ExpressJS Router Crash Course', seconds: 100 }),
              ],
            };
          }
          // Pass 2 returns one already-rejected ID plus a qualifying ASP.NET Core video
          return {
            videos: [
              makeMockInnerTubeNode({ id: 'BadPass1Vid', title: 'Laravel PHP Routing Basics', seconds: 90 }),
              makeMockInnerTubeNode({
                id: 'GoodPass2Yt',
                title: 'ASP.NET Core MVC Routing Deep Explained',
                description: 'Conventional MapControllerRoute and attribute routing in ASP.NET Core.',
                seconds: 125,
              }),
              makeMockInnerTubeNode({
                id: 'GoodPass2B1',
                title: 'ASP.NET Core Endpoint Routing Overview',
                seconds: 110,
              }),
              makeMockInnerTubeNode({
                id: 'GoodPass2C1',
                title: 'ASP.NET Core MVC Controller Routing Guide',
                seconds: 115,
              }),
            ],
          };
        },
      }),
      queue: new SerialJitterQueue({ minDelayMs: 0, maxDelayMs: 0 }),
    }),
    invidious: new InvidiousProvider({
      instances: ['https://inv-unused.example.org'],
      enableRemoteRefresh: false,
    }),
    oembedVerifier: new YouTubeOEmbedVerifier({ fetchImpl: makeAlwaysOkOEmbedFetch() }),
  });

  const memStore = new EduScrollStore(':memory:');
  try {
    const ytDataAdapter = new YouTubeDataApiAdapter(memStore, () => [], {
      discoveryMode: 'zero_cost_first',
      zeroCostEngine: engine,
    });

    const ytProvider = new YouTubeProviderAdapter(async (req) => {
      seenPasses.push({
        retryPass: req.retryPass,
        excludeVideoIds: req.excludeVideoIds,
      });
      const out = await ytDataAdapter.discoverForContextAnchoredQueries({
        queries: req.queries ?? [req.query],
        language: req.userTargetLanguage,
        conceptTarget: req.subConceptTitle ?? req.query,
        subConceptTitle: req.subConceptTitle,
        technicalTerms: req.technicalTerms,
        requiredContextAnchors: req.requiredContextAnchors,
        retryPass: req.retryPass,
        excludeVideoIds: req.excludeVideoIds,
        maxDurationSeconds: req.maxDurationSeconds ?? 180,
      });
      return {
        providerConfigured: out.providerConfigured,
        videos: out.videos,
        retrievalStatus: out.retrievalStatus,
        httpStatus: out.httpStatus,
        errorReason: out.errorDetail,
      };
    });

    let dailymotionCalls = 0;
    const orchestrator = new MultiProviderOrchestrator({
      logger: { info: () => {}, warn: () => {} },
      providers: {
        youtube: ytProvider,
        dailymotion: {
          id: 'dailymotion',
          displayName: 'Dailymotion',
          async search() {
            dailymotionCalls += 1;
            return { provider: 'dailymotion', status: 'empty', videos: [] };
          },
        },
      },
    });

    const out = await orchestrator.discover({
      request: {
        query: 'ASP.NET Core MVC Routing #shorts',
        queries: ['ASP.NET Core MVC Routing #shorts', 'ASP.NET Core MapControllerRoute'],
        subConceptTitle: 'MVC Routing',
        technicalTerms: ['ASP.NET Core', 'MVC', 'Routing'],
        requiredContextAnchors: ['ASP.NET Core'],
        userTargetLanguage: 'en',
        maxDurationSeconds: 180,
      },
      qualifyCandidates: (cands) => ({
        accepted: cands.filter((c) => c.title.includes('ASP.NET Core')),
      }),
    });

    assert.equal(out.winningProvider, 'youtube');
    assert.equal(seenPasses.length, 2, 'Orchestrator must execute Pass 1 and deep retry Pass 2 on YouTube');
    assert.equal(seenPasses[1]?.retryPass, 2);
    assert.deepEqual(
      [...(seenPasses[1]?.excludeVideoIds ?? [])].sort(),
      ['BadPass1Vid', 'BadPass2Vid', 'BadPass3Vid'],
    );
    const goodPass2 = out.accepted.find((v) => v.externalVideoId === 'GoodPass2Yt');
    assert.ok(goodPass2);
    assert.equal(dailymotionCalls, 0, 'Must never leave YouTube when Pass 2 yields qualifying YouTube videos');
    const storedPass2 = memStore.getVideoById(goodPass2!.id);
    assert.ok(storedPass2, 'Pass 2 YouTube video must be persisted in SQLite');
    assert.equal(storedPass2?.externalVideoId, 'GoodPass2Yt');
  } finally {
    memStore.close();
  }
});

test('Stage 4: Hard-failure immediate failover short-circuits remaining InnerTube tiers on 429 and transitions directly via Invidious to Dailymotion', async () => {
  let innerTubeCalls = 0;
  let invidiousCalls = 0;
  let dailymotionCalls = 0;

  const engine = new ZeroCostYouTubeEngine({
    innertube: new InnerTubeProvider({
      clientFactory: async () => ({
        async search() {
          innerTubeCalls += 1;
          throw Object.assign(new Error('HTTP 429 Too Many Requests: bot check'), { status: 429 });
        },
      }),
      queue: new SerialJitterQueue({ minDelayMs: 0, maxDelayMs: 0 }),
    }),
    invidious: new InvidiousProvider({
      instances: ['https://inv-fail-1.example.org', 'https://inv-fail-2.example.org'],
      enableRemoteRefresh: false,
      fetchImpl: (async () => {
        invidiousCalls += 1;
        return new Response('Forbidden', { status: 403 });
      }) as typeof fetch,
    }),
    oembedVerifier: new YouTubeOEmbedVerifier({ fetchImpl: makeAlwaysOkOEmbedFetch() }),
  });

  const memStore = new EduScrollStore(':memory:');
  try {
    const ytDataAdapter = new YouTubeDataApiAdapter(memStore, () => [], {
      discoveryMode: 'zero_cost_first',
      zeroCostEngine: engine,
    });

    const ytProvider = new YouTubeProviderAdapter(async (req) => {
      const out = await ytDataAdapter.discoverForContextAnchoredQueries({
        queries: req.queries ?? [req.query],
        language: req.userTargetLanguage,
        conceptTarget: req.subConceptTitle ?? req.query,
        subConceptTitle: req.subConceptTitle,
        technicalTerms: req.technicalTerms,
        requiredContextAnchors: req.requiredContextAnchors,
        maxDurationSeconds: req.maxDurationSeconds ?? 180,
      });
      return {
        providerConfigured: out.providerConfigured,
        videos: out.videos,
        retrievalStatus: out.retrievalStatus,
        httpStatus: out.httpStatus,
        errorReason: out.errorDetail,
      };
    });

    const mockDailymotion: IVideoProvider = {
      id: 'dailymotion',
      displayName: 'Dailymotion',
      async search() {
        dailymotionCalls += 1;
        return {
          provider: 'dailymotion',
          status: 'ok',
          videos: [
            {
              id: 'dm:x8shortcirc',
              provider: 'DAILYMOTION',
              externalVideoId: 'x8shortcirc',
              title: 'Quick Sort Partitioning Explained',
              description: 'Concise quicksort walkthrough.',
              channelId: 'dm-cs',
              channelTitle: 'CS Daily',
              thumbnailUrl: 'https://s2.dmcdn.net/v/x8shortcirc/x720',
              durationSeconds: 120,
              language: 'en',
              publishedAt: '2026-01-01T00:00:00.000Z',
              viewCount: 3000,
              embeddable: true,
              externalUrl: 'https://www.dailymotion.com/video/x8shortcirc',
              embedUrl: 'https://geo.dailymotion.com/player.html?video=x8shortcirc',
              cachedAt: '2026-01-01T00:00:00.000Z',
            },
          ],
        };
      },
    };

    const orchestrator = new MultiProviderOrchestrator({
      logger: { info: () => {}, warn: () => {} },
      providers: {
        youtube: ytProvider,
        dailymotion: mockDailymotion,
      },
    });

    const out = await orchestrator.discover({
      request: {
        query: 'Quick Sort Partitioning #shorts',
        subConceptTitle: 'Quicksort Partition',
        technicalTerms: ['Quicksort', 'Pivot', 'Partition'],
        requiredContextAnchors: ['Algorithms'],
        userTargetLanguage: 'en',
        maxDurationSeconds: 180,
      },
    });

    assert.equal(innerTubeCalls, 1, 'Hard 429 block must short-circuit Tiers 2, 3, and 4 immediately');
    assert.equal(invidiousCalls, 2, 'Invidious must try at most 2 instances before failing fast');
    assert.equal(out.winningProvider, 'dailymotion');
    assert.equal(dailymotionCalls, 1);
    assert.equal(orchestrator.isYouTubeQuotaCircuitOpen(), true);
  } finally {
    memStore.close();
  }
});

test('Stage 4: Full exhaustion failover tries all 4 healthy YouTube tiers then cleanly falls back to Dailymotion -> PeerTube -> Wikimedia', async () => {
  let innerTubeCalls = 0;
  const callOrder: string[] = [];

  const engine = new ZeroCostYouTubeEngine({
    innertube: new InnerTubeProvider({
      clientFactory: async () => ({
        async search() {
          innerTubeCalls += 1;
          return { videos: [] };
        },
      }),
      queue: new SerialJitterQueue({ minDelayMs: 0, maxDelayMs: 0 }),
    }),
    invidious: new InvidiousProvider({
      instances: ['https://inv-empty.example.org'],
      enableRemoteRefresh: false,
      fetchImpl: (async () =>
        new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch,
    }),
    oembedVerifier: new YouTubeOEmbedVerifier({ fetchImpl: makeAlwaysOkOEmbedFetch() }),
  });

  const memStore = new EduScrollStore(':memory:');
  try {
    const ytDataAdapter = new YouTubeDataApiAdapter(memStore, () => [], {
      discoveryMode: 'zero_cost_first',
      zeroCostEngine: engine,
    });

    const ytProvider = new YouTubeProviderAdapter(async (req) => {
      callOrder.push('youtube');
      const out = await ytDataAdapter.discoverForContextAnchoredQueries({
        queries: req.queries ?? [req.query],
        language: req.userTargetLanguage,
        conceptTarget: req.subConceptTitle ?? req.query,
        subConceptTitle: req.subConceptTitle,
        technicalTerms: req.technicalTerms,
        requiredContextAnchors: req.requiredContextAnchors,
        maxDurationSeconds: req.maxDurationSeconds ?? 180,
      });
      return {
        providerConfigured: out.providerConfigured,
        videos: out.videos,
        retrievalStatus: out.retrievalStatus,
        httpStatus: out.httpStatus,
        errorReason: out.errorDetail,
      };
    });

    const orchestrator = new MultiProviderOrchestrator({
      logger: { info: () => {}, warn: () => {} },
      providers: {
        youtube: ytProvider,
        dailymotion: {
          id: 'dailymotion',
          displayName: 'Dailymotion',
          async search() {
            callOrder.push('dailymotion');
            return { provider: 'dailymotion', status: 'empty', videos: [] };
          },
        },
        peertube: {
          id: 'peertube',
          displayName: 'PeerTube',
          async search() {
            callOrder.push('peertube');
            return { provider: 'peertube', status: 'empty', videos: [] };
          },
        },
        wikimedia: {
          id: 'wikimedia',
          displayName: 'Wikimedia Commons',
          async search() {
            callOrder.push('wikimedia');
            return {
              provider: 'wikimedia',
              status: 'ok',
              videos: [
                {
                  id: 'wm:exhaust99',
                  provider: 'WIKIMEDIA',
                  externalVideoId: 'exhaust99',
                  title: 'Rare Electron Diffraction Animation',
                  description: 'Open-license physics clip.',
                  channelId: 'wm-ch',
                  channelTitle: 'Wikimedia',
                  thumbnailUrl: 'https://upload.wikimedia.org/thumb/ed.jpg',
                  durationSeconds: 75,
                  language: 'en',
                  publishedAt: '2026-01-01T00:00:00.000Z',
                  viewCount: 100,
                  embeddable: true,
                  externalUrl: 'https://commons.wikimedia.org/wiki/?curid=99',
                  directVideoUrl: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/ed.webm',
                  cachedAt: '2026-01-01T00:00:00.000Z',
                },
              ],
            };
          },
        },
      },
    });

    const out = await orchestrator.discover({
      request: {
        query: 'Rare Electron Diffraction #shorts',
        subConceptTitle: 'Electron Diffraction',
        technicalTerms: ['Electron Diffraction', 'De Broglie'],
        requiredContextAnchors: ['Quantum Mechanics'],
        userTargetLanguage: 'en',
        maxDurationSeconds: 180,
      },
    });

    assert.equal(innerTubeCalls, 4, 'Must exhaust all 4 YouTube escalation tiers while healthy');
    assert.deepEqual(callOrder, ['youtube', 'dailymotion', 'peertube', 'wikimedia']);
    assert.equal(out.winningProvider, 'wikimedia');
    assert.equal(
      orchestrator.isYouTubeQuotaCircuitOpen(),
      false,
      'Healthy empty exhaustion must NOT trip the 15-minute YouTube circuit breaker',
    );
  } finally {
    memStore.close();
  }
});

test('YouTubeOEmbedVerifier detects isVertical from oEmbed width/height dimensions', async () => {
  const makeVideo = (id: string): CanonicalVideo => ({
    id: `yt:${id}`,
    provider: 'YOUTUBE',
    externalVideoId: id,
    title: `Lesson ${id}`,
    description: 'Concept breakdown',
    channelId: 'ch-1',
    channelTitle: 'EduChannel',
    thumbnailUrl: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    durationSeconds: 50,
    language: 'en',
    publishedAt: '2026-01-01T00:00:00.000Z',
    viewCount: 500,
    embeddable: true,
    externalUrl: `https://www.youtube.com/watch?v=${id}`,
    embedUrl: `https://www.youtube-nocookie.com/embed/${id}`,
    cachedAt: '2026-01-01T00:00:00.000Z',
  });

  const mockFetch = (async (input: string | URL | Request) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr.includes('VertShort01')) {
      return new Response(
        JSON.stringify({
          title: 'Vertical Short',
          author_name: 'PhysicsQuick',
          width: 113,
          height: 200,
          thumbnail_width: 480,
          thumbnail_height: 360,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(
      JSON.stringify({
        title: 'Horizontal Video',
        author_name: 'PhysicsLecture',
        width: 200,
        height: 113,
        thumbnail_width: 480,
        thumbnail_height: 360,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;

  const verifier = new YouTubeOEmbedVerifier({ fetchImpl: mockFetch, timeoutMs: 500 });
  const result = await verifier.verifyBatch([makeVideo('VertShort01'), makeVideo('HorizClip02')]);

  const vertical = result.verified.find((v) => v.externalVideoId === 'VertShort01');
  const horizontal = result.verified.find((v) => v.externalVideoId === 'HorizClip02');
  assert.equal(vertical?.isVertical, true);
  assert.equal(vertical?.width, 113);
  assert.equal(vertical?.height, 200);
  assert.equal(horizontal?.isVertical, false);
  assert.equal(horizontal?.width, 200);
  assert.equal(horizontal?.height, 113);
});

test('InnerTubeProvider flags ShortsLockupView, /shorts/ URLs, and #shorts titles as isVertical: true and standard 16:9 as isVertical: false', async () => {
  const provider = new InnerTubeProvider({
    clientFactory: async () => ({
      async search() {
        return {
          videos: [
            {
              type: 'ShortsLockupView',
              id: 'ShortNode01',
              title: { text: 'Quick Cell Division' },
              author: { name: 'BioQuick', id: 'ch-bio' },
              duration: { seconds: 42 },
            },
            makeMockInnerTubeNode({
              id: 'HashTagSh02',
              title: 'Newton Laws #SHORTS',
              description: 'Physics summary',
              channelName: 'PhysChannel',
              seconds: 55,
            }),
            makeMockInnerTubeNode({
              id: 'WideVideo03',
              title: 'Standard 16:9 Derivative Explanation',
              description: 'Full horizontal video',
              channelName: 'MathChannel',
              seconds: 120,
            }),
          ],
        };
      },
    }),
    queue: new SerialJitterQueue({ minDelayMs: 0, maxDelayMs: 0 }),
  });

  const result = await provider.search('physics derivative', { language: 'en', limit: 5 });
  assert.equal(result.status, 'ok');
  const shortNode = result.videos.find((v) => v.externalVideoId === 'ShortNode01');
  const hashTagShort = result.videos.find((v) => v.externalVideoId === 'HashTagSh02');
  const wideVideo = result.videos.find((v) => v.externalVideoId === 'WideVideo03');

  assert.equal(shortNode?.isVertical, true);
  assert.equal(shortNode?.externalUrl, 'https://www.youtube.com/shorts/ShortNode01');
  assert.equal(hashTagShort?.isVertical, true);
  assert.equal(wideVideo?.isVertical, false);
});

test('buildYouTubeEscalationTiers with strictShortsOnly keeps preferShorts=true and Shorts bias across all tiers and retry passes', () => {
  const pass1Tiers = buildYouTubeEscalationTiers({
    query: 'quantum mechanics basics',
    subConceptTitle: 'Quantum Mechanics',
    userTargetLanguage: 'en',
    retryPass: 1,
    strictShortsOnly: true,
  });
  const pass2Tiers = buildYouTubeEscalationTiers({
    query: 'quantum mechanics basics',
    subConceptTitle: 'Quantum Mechanics',
    userTargetLanguage: 'en',
    retryPass: 2,
    strictShortsOnly: true,
  });

  assert.ok(pass1Tiers.length >= 2);
  assert.ok(pass2Tiers.length >= 2);

  for (const tier of [...pass1Tiers, ...pass2Tiers]) {
    assert.equal(tier.preferShorts, true, `Tier ${tier.tier} must keep preferShorts=true in strictShortsOnly mode`);
    assert.ok(
      /#shorts\b|\bshorts\b/i.test(tier.query),
      `Tier ${tier.tier} query "${tier.query}" must stay biased toward YouTube Shorts`,
    );
  }
});

test('InnerTubeProvider.search with strictShortsOnly passes shorts filter and prioritizes ShortsLockupView/ReelItem nodes ahead of horizontal Video nodes', async () => {
  const capturedCalls: Array<{ query: string; filters?: Record<string, string> }> = [];
  const provider = new InnerTubeProvider({
    clientFactory: async () => ({
      async search(query, filters) {
        capturedCalls.push({ query, filters });
        return {
          results: [
            makeMockInnerTubeNode({
              id: 'HorizFirst1',
              title: 'Long Horizontal Lecture 1',
              seconds: 95,
            }),
            makeMockInnerTubeNode({
              id: 'HorizFirst2',
              title: 'Long Horizontal Lecture 2',
              seconds: 105,
            }),
            {
              type: 'ShortsLockupView',
              on_tap_endpoint: { payload: { videoId: 'LockupShr01' } },
              overlay_metadata: { primary_text: { text: 'Quantum Tunneling in 45s' } },
              thumbnail_view_model: {
                image: {
                  sources: [{ url: 'https://i.ytimg.com/vi/LockupShr01/oar2.jpg', width: 405, height: 720 }],
                },
              },
            },
            {
              type: 'ReelItem',
              id: 'ReelItem002',
              title: { text: 'Wave-Particle Duality Quick Visual' },
              author: { name: 'PhysicsReels', id: 'ch-phys' },
              duration: { seconds: 50 },
            },
          ],
        };
      },
    }),
    queue: new SerialJitterQueue({ minDelayMs: 0, maxDelayMs: 0 }),
  });

  const result = await provider.search('quantum mechanics #shorts', {
    language: 'en',
    limit: 2,
    preferShorts: true,
    strictShortsOnly: true,
  });

  assert.equal(result.status, 'ok');
  assert.equal(capturedCalls.length, 1);
  assert.equal(capturedCalls[0]?.filters?.type, 'shorts');
  assert.equal(capturedCalls[0]?.filters?.duration, 'under_three_mins');
  assert.deepEqual(
    result.videos.map((v) => v.externalVideoId),
    ['LockupShr01', 'ReelItem002'],
    'ShortsLockupView and ReelItem nodes must be prioritized before horizontal Video nodes prior to slicing to limit',
  );
  assert.ok(result.videos.every((v) => v.isVertical === true));
  assert.ok(result.videos.every((v) => v.externalUrl.includes('/shorts/')));
});

test('ZeroCostYouTubeEngine.searchWithEscalation with strictShortsOnly rejects horizontal videos and escalates Shorts tiers until vertical Shorts satisfy results', async () => {
  const searchedQueries: Array<{ query: string; filters?: Record<string, string> }> = [];
  let callIndex = 0;

  const innertube = new InnerTubeProvider({
    clientFactory: async () => ({
      async search(query, filters) {
        searchedQueries.push({ query, filters });
        callIndex += 1;
        if (callIndex === 1) {
          // Tier 1 returns only standard 16:9 horizontal videos
          return {
            videos: [
              makeMockInnerTubeNode({
                id: 'HorizOnly01',
                title: 'Machine Learning Intro',
                seconds: 95,
              }),
              makeMockInnerTubeNode({
                id: 'HorizOnly02',
                title: 'Neural Nets Overview',
                seconds: 100,
              }),
            ],
          };
        }
        // Tier 2 returns a mix: 1 ShortsLockupView, 1 oEmbed-vertical video, and 1 horizontal video
        return {
          videos: [
            {
              type: 'ShortsLockupView',
              id: 'VertShort01',
              title: { text: 'Gradient Descent in 40 Seconds' },
              author: { name: 'MLReels', id: 'ch-ml' },
              duration: { seconds: 40 },
            },
            makeMockInnerTubeNode({
              id: 'VertOEmb002',
              title: 'Backpropagation Intuition',
              seconds: 55,
            }),
            makeMockInnerTubeNode({
              id: 'HorizLeak03',
              title: 'Wide 16:9 Lecture Clip',
              seconds: 90,
            }),
          ],
        };
      },
    }),
    queue: new SerialJitterQueue({ minDelayMs: 0, maxDelayMs: 0 }),
  });

  const invidious = new InvidiousProvider({
    instances: [],
    enableRemoteRefresh: false,
  });

  const oembedVerifier = new YouTubeOEmbedVerifier({
    fetchImpl: (async (input: string | URL | Request) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const isVerticalByOembed = urlStr.includes('VertShort01') || urlStr.includes('VertOEmb002');
      return new Response(
        JSON.stringify({
          title: 'Verified Video',
          author_name: 'EduCreator',
          width: isVerticalByOembed ? 113 : 200,
          height: isVerticalByOembed ? 200 : 113,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch,
  });

  const engine = new ZeroCostYouTubeEngine({ innertube, invidious, oembedVerifier });
  const outcome = await engine.searchWithEscalation(
    {
      query: 'machine learning basics',
      subConceptTitle: 'Machine Learning',
      language: 'en',
      limit: 5,
      strictShortsOnly: true,
      preferShorts: true,
    },
    { minDesiredResults: 2 },
  );

  assert.ok(searchedQueries.length >= 2, 'Engine must escalate past Tier 1 when Tier 1 only yielded horizontal videos');
  assert.ok(
    searchedQueries.every((c) => c.filters?.type === 'shorts' && /shorts/i.test(c.query)),
    'Every escalated query in strictShortsOnly mode must keep shorts filter and shorts query bias',
  );
  assert.deepEqual(
    outcome.videos.map((v) => v.externalVideoId),
    ['VertShort01', 'VertOEmb002'],
    'Horizontal videos must be strictly excluded while /shorts/ and oEmbed height>width vertical Shorts are accepted',
  );
  assert.ok(outcome.videos.every((v) => v.isVertical === true));
});

test('buildYouTubeEscalationTiers with strictShortsOnly and Arabic preserves Arabic hybrid cues across all tiers and retry passes', () => {
  const pass1Tiers = buildYouTubeEscalationTiers({
    query: 'ما هو System Design #shorts',
    subConceptTitle: 'System Design',
    technicalTerms: ['System Design', 'Load Balancer'],
    requiredContextAnchors: ['Software Engineering'],
    userTargetLanguage: 'ar',
    retryPass: 1,
    strictShortsOnly: true,
  });
  const pass2Tiers = buildYouTubeEscalationTiers({
    query: 'ما هو System Design #shorts',
    subConceptTitle: 'System Design',
    technicalTerms: ['System Design', 'Load Balancer'],
    requiredContextAnchors: ['Software Engineering'],
    userTargetLanguage: 'ar',
    retryPass: 2,
    strictShortsOnly: true,
  });

  assert.ok(pass1Tiers.length >= 3);
  assert.ok(pass2Tiers.length >= 3);

  for (const tier of [...pass1Tiers, ...pass2Tiers]) {
    assert.equal(tier.preferShorts, true);
    assert.ok(
      /#shorts\b|\bshorts\b/i.test(tier.query),
      `Tier ${tier.tier} query "${tier.query}" must stay biased toward Shorts`,
    );
    assert.ok(
      /[\u0600-\u06FF]/.test(tier.query),
      `Tier ${tier.tier} query "${tier.query}" in Arabic strictShortsOnly mode must NEVER drop Arabic cues`,
    );
  }
});

test('ZeroCostYouTubeEngine.searchWithEscalation with languageMode="ar" skips pure English Shorts and escalates until multi-signal Arabic Shorts match', async () => {
  let callIndex = 0;
  const searchedQueries: string[] = [];

  const innertube = new InnerTubeProvider({
    clientFactory: async () => ({
      async search(query) {
        searchedQueries.push(query);
        callIndex += 1;
        if (callIndex === 1) {
          // Tier 1 returns only purely English vertical Shorts -> must be rejected by languageMode='ar'
          return {
            videos: [
              {
                type: 'ShortsLockupView',
                id: 'PureEnSh001',
                title: { text: 'System Design Load Balancer #shorts' },
                description: 'English only explanation of distributed caching.',
                author: { name: 'ByteByteGo', id: 'ch-en-1' },
                duration: { seconds: 45 },
              },
            ],
          };
        }
        // Tier 2 returns 1 mixed Arabic-English Short + 1 English-titled Short from a whitelisted Arabic creator
        return {
          videos: [
            {
              type: 'ShortsLockupView',
              id: 'MixArSh0002',
              title: { text: 'شرح System Design في دقيقة #shorts' },
              description: 'مقدمة مبسطة لهندسة البرمجيات',
              author: { name: 'TechArabic', id: 'ch-ar-1' },
              duration: { seconds: 50 },
            },
            {
              type: 'ShortsLockupView',
              id: 'WhiteAr0003',
              title: { text: 'API Gateway Explained #shorts' },
              description: 'Backend architecture short',
              author: { name: 'Elzero Web School', id: 'ch-elzero' },
              duration: { seconds: 52 },
            },
          ],
        };
      },
    }),
    queue: new SerialJitterQueue({ minDelayMs: 0, maxDelayMs: 0 }),
  });

  const invidious = new InvidiousProvider({
    instances: [],
    enableRemoteRefresh: false,
  });

  const oembedVerifier = new YouTubeOEmbedVerifier({
    fetchImpl: (async () =>
      new Response(
        JSON.stringify({ title: 'Short', author_name: 'Creator', width: 113, height: 200 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch,
  });

  const engine = new ZeroCostYouTubeEngine({ innertube, invidious, oembedVerifier });
  const result = await engine.searchWithEscalation(
    {
      query: 'ما هو System Design #shorts',
      subConceptTitle: 'System Design',
      language: 'ar',
      languageMode: 'ar',
      limit: 5,
      strictShortsOnly: true,
      preferShorts: true,
    },
    { minDesiredResults: 2 },
  );

  assert.ok(searchedQueries.length >= 2, 'Must escalate past Tier 1 when Tier 1 returned only pure-English Shorts');
  assert.ok(
    searchedQueries.every((q) => /[\u0600-\u06FF]/.test(q)),
    'All escalated queries in ar mode must preserve Arabic hybrid cues',
  );
  assert.deepEqual(
    result.videos.map((v) => v.externalVideoId),
    ['MixArSh0002', 'WhiteAr0003'],
    'Must reject pure-English PureEnSh001 and accept mixed-title and whitelisted-creator Arabic Shorts',
  );
});



