import assert from 'node:assert/strict';
import test from 'node:test';
import { EduScrollStore } from '../../../server/store.ts';
import { appendReelsAfterActiveIndex, type ProgressiveReelItem } from '../../shared/deep-curriculum.ts';
import { evaluateHardGates } from '../../shared/sequential-curation.ts';
import {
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

  assert.deepEqual(callOrder, ['youtube', 'dailymotion', 'peertube', 'wikimedia']);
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
