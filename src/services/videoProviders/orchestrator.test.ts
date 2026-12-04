import assert from 'node:assert/strict';
import test from 'node:test';
import { EduScrollStore } from '../../../server/store.ts';
import {
  appendReelsAfterActiveIndex,
  type DocumentContextProfile,
  evaluateStrictQualityGate,
  type ProgressiveReelItem,
  type SubConceptNode,
} from '../../shared/deep-curriculum.ts';
import { calculateRelevanceScore, evaluateHardGates, type SubTopicUnit } from '../../shared/sequential-curation.ts';
import {
  buildFallbackQueryTiers,
  buildVideoDedupKey,
  DailymotionProvider,
  FALLBACK_FAILURE_COOLDOWN_MS,
  type IVideoProvider,
  MultiProviderOrchestrator,
  normalizeDailymotionItems,
  normalizePeerTubeItems,
  normalizeWikimediaPages,
  PeerTubeProvider,
  type ProviderFailoverEvent,
  type ProviderSearchResult,
  sanitizeExternalVideoUrl,
  WikimediaCommonsProvider,
  YOUTUBE_QUOTA_COOLDOWN_MS,
  YouTubeProviderAdapter,
} from './index.ts';

function makeCandidate(
  provider: 'YOUTUBE' | 'DAILYMOTION' | 'PEERTUBE' | 'WIKIMEDIA',
  externalVideoId: string,
  title = 'Binary Search Algorithm Explained',
) {
  const now = new Date().toISOString();
  return {
    id: `${provider.toLowerCase()}:${externalVideoId}`,
    provider,
    externalVideoId,
    title,
    description: 'Concise educational walkthrough of binary search complexity.',
    channelId: `${provider.toLowerCase()}:ch1`,
    channelTitle: 'EduChannel',
    thumbnailUrl: 'https://upload.wikimedia.org/thumb/binary.jpg',
    durationSeconds: 95,
    language: 'en' as const,
    publishedAt: now,
    viewCount: 1200,
    likeCount: 80,
    defaultAudioLanguage: 'en',
    embeddable: true,
    externalUrl:
      provider === 'YOUTUBE'
        ? `https://www.youtube.com/watch?v=${externalVideoId}`
        : provider === 'DAILYMOTION'
          ? `https://www.dailymotion.com/video/${externalVideoId}`
          : provider === 'PEERTUBE'
            ? `https://tilvids.com/w/${externalVideoId}`
            : `https://commons.wikimedia.org/wiki/?curid=${externalVideoId}`,
    ...(provider === 'DAILYMOTION'
      ? { embedUrl: `https://geo.dailymotion.com/player.html?video=${externalVideoId}` }
      : {}),
    ...(provider === 'PEERTUBE'
      ? { embedUrl: `https://tilvids.com/videos/embed/${externalVideoId}` }
      : {}),
    ...(provider === 'WIKIMEDIA'
      ? { directVideoUrl: `https://upload.wikimedia.org/wikipedia/commons/a/ab/${externalVideoId}.webm` }
      : {}),
    cachedAt: now,
  };
}

test('URL sanitizer rejects javascript:, data:, http:, and private/loopback hosts', () => {
  assert.equal(sanitizeExternalVideoUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeExternalVideoUrl('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(sanitizeExternalVideoUrl('http://www.dailymotion.com/video/x123'), null);
  assert.equal(sanitizeExternalVideoUrl('https://localhost/videos/embed/1'), null);
  assert.equal(sanitizeExternalVideoUrl('https://127.0.0.1/videos/embed/1'), null);
  assert.equal(sanitizeExternalVideoUrl('https://192.168.1.50/videos/embed/1'), null);
  assert.equal(sanitizeExternalVideoUrl('https://10.0.0.5/videos/embed/1'), null);
  assert.equal(sanitizeExternalVideoUrl('https://[::1]/videos/embed/1'), null);
  assert.equal(sanitizeExternalVideoUrl('https://metadata.google.internal/v1'), null);
  assert.equal(
    sanitizeExternalVideoUrl('https://geo.dailymotion.com/player.html?video=x8abcde', {
      allowedHosts: ['dailymotion.com', 'geo.dailymotion.com'],
    }),
    'https://geo.dailymotion.com/player.html?video=x8abcde',
  );
  assert.equal(
    sanitizeExternalVideoUrl('https://evil.example.com/player.html?video=x8abcde', {
      allowedHosts: ['dailymotion.com', 'geo.dailymotion.com'],
    }),
    null,
  );
});

test('DailymotionProvider normalizes valid items, filters durations, and sanitizes embedUrl', () => {
  const normalized = normalizeDailymotionItems(
    [
      {
        id: 'x8valid1',
        title: '<b>Photosynthesis</b> Light Reactions',
        description: 'How chlorophyll captures photons.',
        duration: 115,
        thumbnail_720_url: 'https://s1.dmcdn.net/v/test/x720',
        embed_url: 'https://evil.example/embed',
        'owner.screenname': 'BioShort',
        views_total: 4200,
        language: 'en',
        created_time: 1700000000,
      },
      {
        id: 'x8short1',
        title: 'Too Short Clip',
        duration: 5,
      },
      {
        id: 'x8long01',
        title: 'Full 1 Hour Lecture',
        duration: 3600,
      },
    ],
    { userTargetLanguage: 'en', minDurationSeconds: 10, maxDurationSeconds: 240 },
  );

  assert.equal(normalized.length, 1);
  assert.equal(normalized[0]!.provider, 'DAILYMOTION');
  assert.equal(normalized[0]!.externalVideoId, 'x8valid1');
  assert.equal(normalized[0]!.title, 'Photosynthesis Light Reactions');
  // Evil embed URL was replaced by safe geo.dailymotion.com embed
  assert.equal(normalized[0]!.embedUrl, 'https://geo.dailymotion.com/player.html?video=x8valid1');
  assert.equal(normalized[0]!.channelTitle, 'BioShort');
});

test('PeerTubeProvider blocks private/loopback instance hosts, NSFW, and out-of-range clips', () => {
  const normalized = normalizePeerTubeItems(
    [
      {
        uuid: '1111-aaaa',
        name: 'Binary Trees Explained in 2 Minutes',
        description: 'Clear visual explanation of binary search trees.',
        duration: 120,
        embedPath: '/videos/embed/1111-aaaa',
        url: 'https://tilvids.com/w/1111-aaaa',
        thumbnailUrl: 'https://tilvids.com/static/thumbnails/1111.jpg',
        nsfw: false,
        isLive: false,
        language: { id: 'en' },
        account: { host: 'tilvids.com', displayName: 'CS Visuals' },
      },
      {
        uuid: '2222-bbbb',
        name: 'SSRF Localhost Video',
        duration: 90,
        embedPath: '/videos/embed/2222-bbbb',
        account: { host: '127.0.0.1' },
      },
      {
        uuid: '3333-cccc',
        name: 'NSFW Video',
        duration: 90,
        nsfw: true,
        account: { host: 'tilvids.com' },
      },
    ],
    { userTargetLanguage: 'en', minDurationSeconds: 10, maxDurationSeconds: 240 },
  );

  assert.equal(normalized.length, 1);
  assert.equal(normalized[0]!.provider, 'PEERTUBE');
  assert.equal(normalized[0]!.embedUrl, 'https://tilvids.com/videos/embed/1111-aaaa');
  assert.equal(normalized[0]!.channelTitle, 'CS Visuals');
});

test('WikimediaCommonsProvider accepts only video/webm, video/mp4, video/ogg within 10s-240s', () => {
  const normalized = normalizeWikimediaPages(
    {
      '101': {
        pageid: 101,
        title: 'File:Mitosis_animation.webm',
        videoinfo: [
          {
            url: 'https://upload.wikimedia.org/wikipedia/commons/1/12/Mitosis_animation.webm',
            descriptionurl: 'https://commons.wikimedia.org/wiki/File:Mitosis_animation.webm',
            thumburl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/mitosis.jpg',
            mime: 'video/webm',
            duration: 64,
            user: 'BioCommons',
            extmetadata: {
              ImageDescription: { value: '<p>Step-by-step cell division animation.</p>' },
            },
          },
        ],
      },
      '102': {
        pageid: 102,
        title: 'File:Diagram.jpg',
        imageinfo: [
          {
            url: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Diagram.jpg',
            mime: 'image/jpeg',
            duration: 60,
          },
        ],
      },
      '103': {
        pageid: 103,
        title: 'File:BadHost.mp4',
        videoinfo: [
          {
            url: 'https://malicious.example.com/bad.mp4',
            mime: 'video/mp4',
            duration: 60,
          },
        ],
      },
    },
    { userTargetLanguage: 'en', minDurationSeconds: 10, maxDurationSeconds: 240 },
  );

  assert.equal(normalized.length, 1);
  assert.equal(normalized[0]!.provider, 'WIKIMEDIA');
  assert.equal(
    normalized[0]!.directVideoUrl,
    'https://upload.wikimedia.org/wikipedia/commons/1/12/Mitosis_animation.webm',
  );
  assert.equal(normalized[0]!.description, 'Step-by-step cell division animation.');
});

test('MultiProviderOrchestrator: YouTube quota exceeded opens 15-min circuit breaker and bypasses YouTube in 0ms', async () => {
  let fakeNow = 1_700_000_000_000;
  let ytCalls = 0;
  let dmCalls = 0;
  const events: ProviderFailoverEvent[] = [];

  const ytAdapter = new YouTubeProviderAdapter(async () => {
    ytCalls += 1;
    return {
      videos: [],
      retrievalStatus: 'QUOTA_EXHAUSTED',
      httpStatus: 403,
      errorReason: 'quotaExceeded',
    };
  });

  const dmProvider: IVideoProvider = {
    id: 'dailymotion',
    displayName: 'Dailymotion',
    search: async () => {
      dmCalls += 1;
      return {
        provider: 'dailymotion',
        status: 'ok',
        videos: [makeCandidate('DAILYMOTION', `x8dm000${dmCalls}`)],
      };
    },
  };

  const silentLogger = { info: () => {}, warn: () => {} };
  const orchestrator = new MultiProviderOrchestrator({
    nowFn: () => fakeNow,
    providers: { youtube: ytAdapter, dailymotion: dmProvider },
    logger: silentLogger,
  });

  // First call: YouTube fails with quota_exceeded -> circuit opens -> Dailymotion wins
  const first = await orchestrator.discover({
    request: { query: 'binary search', userTargetLanguage: 'en' },
    onFailoverEvent: (ev) => events.push(ev),
  });
  assert.equal(ytCalls, 1);
  assert.equal(dmCalls, 1);
  assert.equal(first.winningProvider, 'dailymotion');
  assert.equal(first.youtubeCircuitOpen, true);
  assert.ok(events.some((e) => e.type === 'youtube_circuit_opened'));

  // Second call 1 minute later: YouTube MUST be skipped (ytCalls remains 1!)
  fakeNow += 60_000;
  const second = await orchestrator.discover({
    request: { query: 'merge sort', userTargetLanguage: 'en' },
  });
  assert.equal(ytCalls, 1);
  assert.equal(dmCalls, 2);
  assert.equal(second.winningProvider, 'dailymotion');
  assert.equal(second.triedProviders[0]?.provider, 'youtube');
  assert.equal(second.triedProviders[0]?.skipped, true);
  assert.equal(second.triedProviders[0]?.skipReason, 'QUOTA_CIRCUIT_OPEN');

  // After 15-minute cooldown expires, YouTube is re-tried
  fakeNow += YOUTUBE_QUOTA_COOLDOWN_MS + 1_000;
  assert.equal(orchestrator.isYouTubeQuotaCircuitOpen(), false);
  await orchestrator.discover({
    request: { query: 'quicksort', userTargetLanguage: 'en' },
  });
  assert.equal(ytCalls, 2);
});

test('MultiProviderOrchestrator: Trigger B (0 qualifying videos after quality gate) cascades YouTube -> Dailymotion -> PeerTube -> Wikimedia', async () => {
  const callOrder: string[] = [];
  const makeMockProvider = (
    id: 'youtube' | 'dailymotion' | 'peertube' | 'wikimedia',
    providerEnum: 'YOUTUBE' | 'DAILYMOTION' | 'PEERTUBE' | 'WIKIMEDIA',
    videoId: string,
    title: string,
  ): IVideoProvider => ({
    id,
    displayName: id,
    search: async () => {
      callOrder.push(id);
      return {
        provider: id,
        status: 'ok',
        videos: [makeCandidate(providerEnum, videoId, title)],
      };
    },
  });

  const orchestrator = new MultiProviderOrchestrator({
    logger: { info: () => {}, warn: () => {} },
    providers: {
      youtube: makeMockProvider('youtube', 'YOUTUBE', 'abc12345678', 'Unrelated Music Video'),
      dailymotion: makeMockProvider('dailymotion', 'DAILYMOTION', 'x8unrelated', 'Sports Highlights'),
      peertube: makeMockProvider('peertube', 'PEERTUBE', 'pt-unrelated', 'Gaming Stream'),
      wikimedia: makeMockProvider('wikimedia', 'WIKIMEDIA', 'wm-999', 'Calvin Cycle Chloroplast Mechanism'),
    },
  });

  const res = await orchestrator.discover({
    request: { query: 'Calvin cycle photosynthesis', userTargetLanguage: 'en' },
    qualifyCandidates: (cands) => ({
      accepted: cands.filter((c) => c.title.toLowerCase().includes('calvin cycle')),
    }),
  });

  assert.deepEqual(callOrder, ['youtube', 'youtube', 'dailymotion', 'peertube', 'wikimedia']);
  assert.equal(res.winningProvider, 'wikimedia');
  assert.equal(res.accepted.length, 1);
  assert.equal(res.allProvidersExhausted, false);
});

test('MultiProviderOrchestrator: 3 consecutive errors on a fallback provider opens 5-minute guard', async () => {
  let fakeNow = 1_700_000_000_000;
  let dmCalls = 0;
  let ptCalls = 0;

  const ytEmpty: IVideoProvider = {
    id: 'youtube',
    displayName: 'YouTube',
    search: async () => ({ provider: 'youtube', status: 'empty', videos: [] }),
  };
  const dmFlaky: IVideoProvider = {
    id: 'dailymotion',
    displayName: 'Dailymotion',
    search: async () => {
      dmCalls += 1;
      return { provider: 'dailymotion', status: 'error', videos: [], errorReason: 'HTTP 503' };
    },
  };
  const ptOk: IVideoProvider = {
    id: 'peertube',
    displayName: 'PeerTube',
    search: async () => {
      ptCalls += 1;
      return {
        provider: 'peertube',
        status: 'ok',
        videos: [makeCandidate('PEERTUBE', `pt-ok-${ptCalls}`)],
      };
    },
  };

  const orchestrator = new MultiProviderOrchestrator({
    nowFn: () => fakeNow,
    logger: { info: () => {}, warn: () => {} },
    providers: { youtube: ytEmpty, dailymotion: dmFlaky, peertube: ptOk },
  });

  for (let i = 0; i < 3; i++) {
    const out = await orchestrator.discover({
      request: { query: 'binary search', userTargetLanguage: 'en' },
    });
    assert.equal(out.winningProvider, 'peertube');
  }
  assert.equal(dmCalls, 3);

  // 4th call: Dailymotion must be skipped immediately
  const fourth = await orchestrator.discover({
    request: { query: 'binary search', userTargetLanguage: 'en' },
  });
  assert.equal(dmCalls, 3);
  assert.equal(fourth.winningProvider, 'peertube');
  assert.equal(
    fourth.triedProviders.find((t) => t.provider === 'dailymotion')?.skipReason,
    'PROVIDER_CIRCUIT_OPEN',
  );

  // After 5-minute cooldown expires, Dailymotion is re-attempted
  fakeNow += FALLBACK_FAILURE_COOLDOWN_MS + 1_000;
  await orchestrator.discover({
    request: { query: 'binary search', userTargetLanguage: 'en' },
  });
  assert.equal(dmCalls, 4);
});

test('MultiProviderOrchestrator: AbortSignal cleanly aborts mid-failover and prevents downstream calls', async () => {
  const controller = new AbortController();
  let dmCalled = false;

  const ytSlow: IVideoProvider = {
    id: 'youtube',
    displayName: 'YouTube',
    search: async () => {
      controller.abort();
      return { provider: 'youtube', status: 'empty', videos: [] };
    },
  };
  const dmNever: IVideoProvider = {
    id: 'dailymotion',
    displayName: 'Dailymotion',
    search: async () => {
      dmCalled = true;
      return { provider: 'dailymotion', status: 'ok', videos: [makeCandidate('DAILYMOTION', 'x8never')] };
    },
  };

  const orchestrator = new MultiProviderOrchestrator({
    logger: { info: () => {}, warn: () => {} },
    providers: { youtube: ytSlow, dailymotion: dmNever },
  });

  const out = await orchestrator.discover({
    request: { query: 'graph theory', userTargetLanguage: 'en', signal: controller.signal },
  });
  assert.equal(out.aborted, true);
  assert.equal(dmCalled, false);
});

test('Cross-provider deduplication, evaluateHardGates, and SQLite store support all 4 providers', () => {
  const dmVideo = makeCandidate('DAILYMOTION', 'shared12345');
  const ptVideo = makeCandidate('PEERTUBE', 'shared12345');
  const wmVideo = makeCandidate('WIKIMEDIA', 'wm-777');

  assert.notEqual(
    buildVideoDedupKey(dmVideo.provider, dmVideo.externalVideoId),
    buildVideoDedupKey(ptVideo.provider, ptVideo.externalVideoId),
  );

  // evaluateHardGates validates Dailymotion, PeerTube, and Wikimedia with HTTPS embedUrl/directVideoUrl
  assert.equal(evaluateHardGates({ video: dmVideo }, 'en', 240).passed, true);
  assert.equal(evaluateHardGates({ video: ptVideo }, 'en', 240).passed, true);
  assert.equal(evaluateHardGates({ video: wmVideo }, 'en', 240).passed, true);
  assert.equal(
    evaluateHardGates({ video: { ...wmVideo, directVideoUrl: 'javascript:alert(1)' } }, 'en', 240).passed,
    false,
  );

  // appendReelsAfterActiveIndex deduplicates by composite provider:videoId
  const makeReel = (video: ReturnType<typeof makeCandidate>): ProgressiveReelItem => ({
    id: `sc1_${video.provider}_${video.externalVideoId}`,
    youtubeVideoId: video.externalVideoId,
    video,
    pageNumber: 1,
    orderInPage: 0,
    mainConceptTitle: 'Algorithms',
    subConceptTitle: 'Binary Search',
    subConceptId: 'sc1',
    isMainConcept: true,
    matchScore: 90,
    targetLanguage: 'en',
    reasonShort: 'Verified match',
    keyFactsFromPdf: ['O(log n)'],
  });

  const appended = appendReelsAfterActiveIndex([], [makeReel(dmVideo), makeReel(ptVideo), makeReel(dmVideo)], 0);
  assert.equal(appended.addedCount, 2);

  // SQLite store persists and hydrates Dailymotion, PeerTube, and Wikimedia with embedUrl / directVideoUrl
  const memStore = new EduScrollStore(':memory:');
  try {
    const savedDm = memStore.upsertVideo(dmVideo);
    const savedPt = memStore.upsertVideo(ptVideo);
    const savedWm = memStore.upsertVideo(wmVideo);

    const loadedDm = memStore.getVideoById(savedDm.id);
    const loadedPt = memStore.getVideoById(savedPt.id);
    const loadedWm = memStore.getVideoById(savedWm.id);

    assert.equal(loadedDm?.provider, 'DAILYMOTION');
    assert.equal(loadedDm?.embedUrl, dmVideo.embedUrl);
    assert.equal(loadedPt?.provider, 'PEERTUBE');
    assert.equal(loadedPt?.embedUrl, ptVideo.embedUrl);
    assert.equal(loadedWm?.provider, 'WIKIMEDIA');
    assert.equal(loadedWm?.directVideoUrl, wmVideo.directVideoUrl);
  } finally {
    memStore.close();
  }
});

test('Provider HTTP classes isolate network errors and non-200 responses cleanly without throwing', async () => {
  const failingFetch: typeof fetch = async () => {
    throw new Error('Network down');
  };

  const dm = new DailymotionProvider({ fetchFn: failingFetch, timeoutMs: 200 });
  const pt = new PeerTubeProvider({ fetchFn: failingFetch, timeoutMs: 200 });
  const wm = new WikimediaCommonsProvider({ fetchFn: failingFetch, timeoutMs: 200 });

  const [r1, r2, r3] = await Promise.all([
    dm.search({ query: 'calculus', userTargetLanguage: 'en' }),
    pt.search({ query: 'calculus', userTargetLanguage: 'en' }),
    wm.search({ query: 'calculus', userTargetLanguage: 'en' }),
  ]);

  assert.equal(r1.status, 'error');
  assert.equal(r2.status, 'error');
  assert.equal(r3.status, 'error');
});

test('3-tier progressive fallback query relaxation builds compact anchored tiers and stops once >= 3 candidates arrive', async () => {
  const tiers = buildFallbackQueryTiers({
    query: 'شرح ASP.NET Core MVC Routing Controller بالعربي باختصار',
    subConceptTitle: 'التوجيه في MVC',
    technicalTerms: ['MVC', 'Routing', 'Controller'],
    requiredContextAnchors: ['ASP.NET Core'],
    userTargetLanguage: 'ar',
  });

  assert.equal(tiers.length, 3);
  assert.equal(tiers[0]!.tier, 'A');
  assert.equal(tiers[0]!.useLanguageParam, true);
  assert.ok(tiers[0]!.query.split(/\s+/).length <= 5, `Tier A should be compact <= 5 words, got: ${tiers[0]!.query}`);
  assert.equal(tiers[1]!.tier, 'B');
  assert.equal(tiers[1]!.useLanguageParam, false);
  assert.equal(tiers[2]!.tier, 'C');
  assert.equal(tiers[2]!.useLanguageParam, false);
  assert.ok(tiers[2]!.query.toLowerCase().includes('asp.net core'));

  // Simulate Dailymotion returning 0 results when `languages=ar` is set (Tier A),
  // and returning 3 valid results (including one 420s and two <= 240s) when Tier B omits `languages`.
  const calledUrls: string[] = [];
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    calledUrls.push(url);
    const parsed = new URL(url);
    if (parsed.searchParams.has('languages')) {
      return new Response(JSON.stringify({ list: [] }), { status: 200 });
    }
    return new Response(
      JSON.stringify({
        list: [
          {
            id: 'x9long420',
            title: 'ASP.NET Core MVC Routing Deep Dive',
            description: 'Explains MVC controller routing endpoints.',
            duration: 420,
            'owner.screenname': 'DotNetLab',
            views_total: 900,
            language: 'en',
          },
          {
            id: 'x9short90',
            title: 'ASP.NET Core MVC Routing Quick Guide',
            description: 'Explains attribute and conventional routing.',
            duration: 90,
            'owner.screenname': 'DotNetLab',
            views_total: 500,
            language: 'en',
          },
          {
            id: 'x9short180',
            title: 'ASP.NET Core Controller Routing Explained',
            description: 'Fast overview of MVC routing pipeline.',
            duration: 180,
            'owner.screenname': 'DotNetLab',
            views_total: 300,
            language: 'en',
          },
        ],
      }),
      { status: 200 },
    );
  };

  const dm = new DailymotionProvider({ fetchFn: mockFetch, proxyUrl: null });
  const result = await dm.search({
    query: 'شرح ASP.NET Core MVC Routing بالعربي',
    subConceptTitle: 'MVC Routing',
    technicalTerms: ['MVC', 'Routing'],
    requiredContextAnchors: ['ASP.NET Core'],
    userTargetLanguage: 'ar',
    minDurationSeconds: 15,
    maxDurationSeconds: 600,
  });

  // Stopped after Tier B (2 calls, never needed Tier C because >= 3 candidates were found)
  assert.equal(calledUrls.length, 2);
  assert.equal(result.status, 'ok');
  assert.equal(result.tierUsed, 'B');
  assert.equal(result.videos.length, 3);
  // Short videos (<= 240s) must be prioritized ahead of longer 420s video
  assert.ok(result.videos[0]!.durationSeconds <= 240);
  assert.ok(result.videos[1]!.durationSeconds <= 240);
  assert.equal(result.videos[2]!.durationSeconds, 420);
  assert.equal(
    result.videos[0]!.embedUrl,
    `https://geo.dailymotion.com/player.html?video=${result.videos[0]!.externalVideoId}`,
  );
});

test('Fair fallback scoring accepts strong Dailymotion/PeerTube/Wikimedia lessons (>=75), preserves strict CONTEXT_DRIFT, and allows labeled English technical fallback', () => {
  const contextProfile: DocumentContextProfile = {
    sourceDocumentLanguage: 'ar',
    userTargetLanguage: 'ar',
    primaryDomain: 'ASP.NET Core MVC Web Development',
    techStackOrFramework: ['ASP.NET Core', 'C#', 'MVC'],
    requiredContextAnchors: ['ASP.NET Core', 'MVC'],
    forbiddenDriftTerms: ['Laravel', 'PHP', 'Django', 'Spring Boot'],
    documentSummary: 'دليل تطوير تطبيقات الويب باستخدام ASP.NET Core MVC.',
  };

  const subConcept: SubConceptNode = {
    id: 'p1_c1',
    pageNumber: 1,
    orderInPage: 1,
    title: 'التوجيه في ASP.NET Core MVC',
    explanation: 'كيف يربط Routing الطلبات بالـ Controllers.',
    keyFactsFromPdf: ['MapControllerRoute defines conventional MVC routing', 'Attribute routing uses [Route] on actions'],
    isMainConcept: true,
    technicalTerms: ['ASP.NET Core', 'MVC', 'Routing', 'Controller'],
  };

  // 1) Strong Dailymotion English technical lesson (180s) for an Arabic session -> passes >= 75 as labeled fallback
  const dmShort = evaluateStrictQualityGate({
    candidate: {
      provider: 'DAILYMOTION',
      externalVideoId: 'x9aspnet1',
      title: 'ASP.NET Core MVC Routing Tutorial for Beginners',
      description: 'Learn how MapControllerRoute and attribute routing map HTTP requests to MVC controllers.',
      channelTitle: 'CodeClips',
      durationSeconds: 180,
      language: 'en',
      defaultAudioLanguage: 'en',
      embedUrl: 'https://geo.dailymotion.com/player.html?video=x9aspnet1',
      viewCount: 850,
    },
    subConcept,
    mainConceptTitle: 'ASP.NET Core MVC',
    contextProfile,
  });
  assert.equal(dmShort.passed, true);
  assert.ok(dmShort.score >= 80, `Expected strong short fallback >= 80, got ${dmShort.score}`);
  assert.equal(dmShort.isFallbackLanguage, true);

  // 2) Longer PeerTube lecture (420s) scores lower than 180s short clip but still passes >= 75
  const ptLong = evaluateStrictQualityGate({
    candidate: {
      provider: 'PEERTUBE',
      externalVideoId: 'pt-aspnet-420',
      title: 'ASP.NET Core MVC Routing Lecture',
      description: 'Detailed walkthrough of MapControllerRoute and MVC controller actions.',
      channelTitle: 'UniPeerTube',
      durationSeconds: 420,
      language: 'en',
      defaultAudioLanguage: 'en',
      embedUrl: 'https://tilvids.com/videos/embed/pt-aspnet-420',
      viewCount: 120,
    },
    subConcept,
    mainConceptTitle: 'ASP.NET Core MVC',
    contextProfile,
  });
  assert.equal(ptLong.passed, true);
  assert.ok(ptLong.score >= 75, `Expected valid 420s PeerTube fallback >= 75, got ${ptLong.score}`);
  assert.ok(dmShort.score > ptLong.score, 'Short <= 240s fallback should rank higher than 420s fallback');

  // 3) CONTEXT_DRIFT (Laravel/PHP video) MUST STILL be hard-rejected with score 0 on fallback providers!
  const dmDrift = evaluateStrictQualityGate({
    candidate: {
      provider: 'DAILYMOTION',
      externalVideoId: 'x9laravel',
      title: 'Laravel PHP MVC Routing Tutorial',
      description: 'Learn PHP Laravel routes and controllers quickly.',
      channelTitle: 'PHPCasts',
      durationSeconds: 120,
      language: 'en',
      defaultAudioLanguage: 'en',
      embedUrl: 'https://geo.dailymotion.com/player.html?video=x9laravel',
      viewCount: 5000,
    },
    subConcept,
    mainConceptTitle: 'ASP.NET Core MVC',
    contextProfile,
  });
  assert.equal(dmDrift.passed, false);
  assert.equal(dmDrift.score, 0);
  assert.equal(dmDrift.rejectionReason, 'CONTEXT_DRIFT');

  // 4) Sequential-curation calculateRelevanceScore awards fair 70/20/10 score without YouTube whitelist penalty
  const subTopic: SubTopicUnit = {
    unitId: 'u1',
    pageNumber: 1,
    orderIndex: 1,
    title: 'Binary Search',
    conceptSummary: 'Divide sorted array in half to find target in O(log n) time.',
    keywordsPrimary: ['Binary Search', 'sorted array'],
    keywordsEnglish: ['Binary Search', 'O(log n)'],
    searchQueries: { en: ['Binary Search explained'] },
  };
  const wmCandidate = makeCandidate('WIKIMEDIA', 'wm-555', 'Binary Search Algorithm Explained');
  const wmScore = calculateRelevanceScore(subTopic, { video: wmCandidate }, 600);
  assert.ok(wmScore.relevanceScore >= 75, `Expected fair Wikimedia relevance >= 75, got ${wmScore.relevanceScore}`);
});

test('MultiProviderOrchestrator emits exact [Fallback:Provider] diagnostic logs and fallback_diagnostic events', async () => {
  const logs: string[] = [];
  const events: ProviderFailoverEvent[] = [];

  const ytQuota: IVideoProvider = {
    id: 'youtube',
    displayName: 'YouTube',
    search: async () => ({
      provider: 'youtube',
      status: 'quota_exceeded',
      httpStatus: 403,
      videos: [],
      errorReason: 'quotaExceeded',
    }),
  };

  const dmProvider: IVideoProvider = {
    id: 'dailymotion',
    displayName: 'Dailymotion',
    search: async () => ({
      provider: 'dailymotion',
      status: 'ok',
      queryUsed: 'ASP.NET Core Routing',
      videos: [makeCandidate('DAILYMOTION', 'x9diag1', 'Laravel Routing')],
    }),
  };

  const ptProvider: IVideoProvider = {
    id: 'peertube',
    displayName: 'PeerTube',
    search: async () => ({
      provider: 'peertube',
      status: 'ok',
      queryUsed: 'ASP.NET Core Routing',
      videos: [makeCandidate('PEERTUBE', 'pt-diag-2', 'ASP.NET Core Routing Explained')],
    }),
  };

  const orchestrator = new MultiProviderOrchestrator({
    logger: { info: (msg?: unknown) => logs.push(String(msg)), warn: () => {} },
    providers: { youtube: ytQuota, dailymotion: dmProvider, peertube: ptProvider },
  });

  const out = await orchestrator.discover({
    request: { query: 'ASP.NET Core Routing', userTargetLanguage: 'en' },
    onFailoverEvent: (ev) => events.push(ev),
    qualifyCandidates: (cands) => {
      const accepted = cands.filter((c) => c.title.includes('ASP.NET Core'));
      const droppedReasons: Record<string, number> =
        accepted.length < cands.length ? { CONTEXT_DRIFT: cands.length - accepted.length } : {};
      return { accepted, rejectedCount: cands.length - accepted.length, droppedReasons };
    },
  });

  assert.equal(out.winningProvider, 'peertube');
  assert.ok(
    logs.some((line) =>
      line.includes('[Fallback:Dailymotion] query="ASP.NET Core Routing" -> rawCount=1 -> acceptedCount=0 (droppedReasons: CONTEXT_DRIFT=1)'),
    ),
    `Expected exact Dailymotion diagnostic log, got: ${logs.join('\n')}`,
  );
  assert.ok(
    logs.some((line) =>
      line.includes('[Fallback:PeerTube] query="ASP.NET Core Routing" -> rawCount=1 -> acceptedCount=1 (droppedReasons: none)'),
    ),
    `Expected exact PeerTube diagnostic log, got: ${logs.join('\n')}`,
  );
  assert.equal(events.filter((e) => e.type === 'fallback_diagnostic').length, 2);
});

test('MultiProviderOrchestrator: sticky YouTube Pass 2 retry passes excludeVideoIds and stays on YouTube without touching Dailymotion', async () => {
  const requestsSeen: Array<{ retryPass?: number; excludeVideoIds?: string[] }> = [];
  let dmCalls = 0;

  const ytProvider: IVideoProvider = {
    id: 'youtube',
    displayName: 'YouTube',
    search: async (req) => {
      requestsSeen.push({ retryPass: req.retryPass, excludeVideoIds: req.excludeVideoIds });
      if ((req.retryPass ?? 1) < 2) {
        return {
          provider: 'youtube',
          status: 'ok',
          videos: [makeCandidate('YOUTUBE', 'reject00001', 'Unrelated Vlog')],
        };
      }
      return {
        provider: 'youtube',
        status: 'ok',
        videos: [
          makeCandidate('YOUTUBE', 'reject00001', 'Unrelated Vlog'),
          makeCandidate('YOUTUBE', 'accept00002', 'Binary Search Algorithm Explained'),
        ],
      };
    },
  };

  const dmProvider: IVideoProvider = {
    id: 'dailymotion',
    displayName: 'Dailymotion',
    search: async () => {
      dmCalls += 1;
      return {
        provider: 'dailymotion',
        status: 'ok',
        videos: [makeCandidate('DAILYMOTION', 'x9unused', 'Binary Search')],
      };
    },
  };

  const orchestrator = new MultiProviderOrchestrator({
    logger: { info: () => {}, warn: () => {} },
    providers: { youtube: ytProvider, dailymotion: dmProvider },
  });

  const res = await orchestrator.discover({
    request: { query: 'binary search', userTargetLanguage: 'en' },
    qualifyCandidates: (cands) => ({
      accepted: cands.filter((c) => c.title.toLowerCase().includes('binary search')),
    }),
  });

  assert.equal(res.winningProvider, 'youtube');
  assert.equal(res.accepted.length, 1);
  assert.equal(res.accepted[0]?.externalVideoId, 'accept00002');
  assert.equal(requestsSeen.length, 2);
  assert.equal(requestsSeen[1]?.retryPass, 2);
  assert.deepEqual(requestsSeen[1]?.excludeVideoIds, ['reject00001']);
  assert.equal(dmCalls, 0);
});

test('Phase 3: buildFallbackQueryTiers strips site: operators and #shorts, and uses fallbackEnglishQueries for cross-lingual Tier C', () => {
  const tiers = buildFallbackQueryTiers({
    query: 'site:youtube.com شرح Min-Max Normalization #shorts بالعربي',
    subConceptTitle: 'تطبيع البيانات باستخدام Min-Max',
    searchableConceptEn: 'Min-Max Normalization and Outliers',
    fallbackEnglishQueries: ['site:youtube.com "min-max normalization" outliers RL explained #shorts'],
    technicalTerms: ['min-max normalization', 'RL'],
    requiredContextAnchors: ['LLM'],
    userTargetLanguage: 'ar',
  });

  assert.equal(tiers.length, 3);
  for (const tier of tiers) {
    assert.ok(!/site:/i.test(tier.query), `Fallback query must never contain site: operator (got: ${tier.query})`);
    assert.ok(!/#shorts/i.test(tier.query), `Fallback query must never contain #shorts (got: ${tier.query})`);
  }
  assert.equal(tiers[2]!.tier, 'C');
  assert.equal(tiers[2]!.useLanguageParam, false);
  assert.match(tiers[2]!.query.toLowerCase(), /min-max/);
  assert.match(tiers[2]!.query.toLowerCase(), /llm/);
});


