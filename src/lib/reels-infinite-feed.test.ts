import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { EduScrollStore } from '../../server/store.ts';
import type { CanonicalVideo } from '../shared/contracts.ts';
import {
  buildInterestDiscoveryQueries,
  createDefaultUserPreferences,
  evaluateRecencyPriorityScore,
  isRareReappearanceEligible,
  RARE_REAPPEARANCE_INTERVAL,
  resolveRareReappearanceSlot,
  scoreAndRankInterestCandidates,
} from '../shared/recommendation/index.ts';
import {
  appendUniqueFeedItems,
  buildExcludeVideoIdsParam,
  clearPersistedSeenMemoryCache,
  getLocalDailyDateKey,
  INTEREST_PREFETCH_BATCH_SIZE,
  loadPersistedSeenVideoIds,
  mergePersistedSeenVideoIds,
  recordPersistedSeenVideoId,
  REELS_INITIAL_BATCH_SIZE,
  seedSeenVideoIds,
  shouldPrefetchInterestBatch,
  shouldPreloadInterestsForFileEnd,
  shouldTransitionFileToInterests,
} from './reels-infinite-feed.ts';

function makeVideo(
  idx: number,
  overrides: Partial<CanonicalVideo> = {},
): CanonicalVideo {
  const ext = overrides.externalVideoId ?? `vid${String(idx).padStart(8, '0')}`;
  return {
    id: overrides.id ?? `yt:${ext}`,
    provider: 'YOUTUBE',
    externalVideoId: ext,
    title: overrides.title ?? `Machine Learning Concept #${idx} Explained in 1 Minute #shorts`,
    description:
      overrides.description ??
      'Clear educational short tutorial covering machine learning fundamentals, gradient descent, and practical intuition.',
    channelId: overrides.channelId ?? `ch-${idx % 7}`,
    channelTitle: overrides.channelTitle ?? `EduChannel ${idx % 7}`,
    thumbnailUrl: `https://i.ytimg.com/vi/${ext}/hqdefault.jpg`,
    durationSeconds: overrides.durationSeconds ?? 58,
    language: overrides.language ?? 'en',
    publishedAt: overrides.publishedAt ?? '2026-11-25T10:00:00.000Z',
    viewCount: overrides.viewCount ?? 15000,
    likeCount: overrides.likeCount ?? 800,
    defaultAudioLanguage: 'en',
    embeddable: true,
    externalUrl: `https://www.youtube.com/shorts/${ext}`,
    embedUrl: `https://www.youtube-nocookie.com/embed/${ext}`,
    isVertical: true,
    cachedAt: '2026-12-08T00:00:00.000Z',
    ...overrides,
  };
}

// ============================================================================
// 1. Batched Infinite Prefetching in Reels (Interest Mode Only)
// ============================================================================

test('Reels Interest Mode constants use 5-item initial batch and 2-3 item prefetch batch', () => {
  assert.equal(REELS_INITIAL_BATCH_SIZE, 5);
  assert.ok(
    INTEREST_PREFETCH_BATCH_SIZE >= 2 && INTEREST_PREFETCH_BATCH_SIZE <= 3,
    `Expected prefetch batch size in [2, 3], got ${INTEREST_PREFETCH_BATCH_SIZE}`,
  );
});

test('shouldPrefetchInterestBatch triggers strictly at 4th or 5th video of 5 and never in DOCUMENT_MODE', () => {
  // Initial 5-video batch in INTEREST_MODE
  assert.equal(
    shouldPrefetchInterestBatch({
      feedMode: 'INTEREST_MODE',
      activeIndex: 0,
      totalItems: 5,
      isFetching: false,
    }),
    false,
  );
  assert.equal(
    shouldPrefetchInterestBatch({
      feedMode: 'INTEREST_MODE',
      activeIndex: 2, // 3rd video
      totalItems: 5,
      isFetching: false,
    }),
    false,
  );
  assert.equal(
    shouldPrefetchInterestBatch({
      feedMode: 'INTEREST_MODE',
      activeIndex: 3, // 4th video (2 before end)
      totalItems: 5,
      isFetching: false,
    }),
    true,
  );
  assert.equal(
    shouldPrefetchInterestBatch({
      feedMode: 'INTEREST_MODE',
      activeIndex: 4, // 5th video (last item)
      totalItems: 5,
      isFetching: false,
    }),
    true,
  );

  // After appending 3 new videos (total 8), indices 3..5 stop triggering; 6 & 7 trigger next batch
  assert.equal(
    shouldPrefetchInterestBatch({
      feedMode: 'INTEREST_MODE',
      activeIndex: 4,
      totalItems: 8,
      isFetching: false,
    }),
    false,
  );
  assert.equal(
    shouldPrefetchInterestBatch({
      feedMode: 'INTEREST_MODE',
      activeIndex: 6,
      totalItems: 8,
      isFetching: false,
    }),
    true,
  );

  // Respects in-flight lock and retry cooldown
  assert.equal(
    shouldPrefetchInterestBatch({
      feedMode: 'INTEREST_MODE',
      activeIndex: 4,
      totalItems: 5,
      isFetching: true,
    }),
    false,
  );
  assert.equal(
    shouldPrefetchInterestBatch({
      feedMode: 'INTEREST_MODE',
      activeIndex: 4,
      totalItems: 5,
      isFetching: false,
      retryBlockedUntilMs: 2000,
      nowMs: 1500,
    }),
    false,
  );

  // STRICT ISOLATION: File-based ("من ملفك" / DOCUMENT_MODE) NEVER triggers interest prefetch
  for (let idx = 0; idx < 5; idx++) {
    assert.equal(
      shouldPrefetchInterestBatch({
        feedMode: 'DOCUMENT_MODE',
        activeIndex: idx,
        totalItems: 5,
        isFetching: false,
      }),
      false,
    );
  }
});

test('appendUniqueFeedItems appends seamlessly without mutating or reordering existing items', () => {
  const initial = [1, 2, 3, 4, 5].map((i) => ({ video: makeVideo(i) }));
  const incoming = [4, 5, 6, 7, 8, 9].map((i) => ({ video: makeVideo(i) }));
  const seen = seedSeenVideoIds(initial);

  const merged = appendUniqueFeedItems(initial, incoming, seen, INTEREST_PREFETCH_BATCH_SIZE);
  assert.equal(merged.addedCount, INTEREST_PREFETCH_BATCH_SIZE);
  assert.equal(merged.nextItems.length, 5 + INTEREST_PREFETCH_BATCH_SIZE);
  // Existing items keep exact order and object identity
  for (let i = 0; i < 5; i++) {
    assert.strictEqual(merged.nextItems[i], initial[i]);
  }
  assert.equal(merged.nextItems[5]!.video.externalVideoId, makeVideo(6).externalVideoId);
  assert.equal(merged.nextItems[6]!.video.externalVideoId, makeVideo(7).externalVideoId);
  assert.equal(merged.nextItems[7]!.video.externalVideoId, makeVideo(8).externalVideoId);

  const excludeParam = buildExcludeVideoIdsParam(merged.nextItems, merged.nextSeenIds, 20);
  assert.ok(excludeParam.includes(makeVideo(1).externalVideoId));
  assert.ok(excludeParam.includes(makeVideo(8).externalVideoId));
});

test('File-mode end helpers stay isolated and only trigger at document end', () => {
  assert.equal(
    shouldPreloadInterestsForFileEnd({
      feedMode: 'DOCUMENT_MODE',
      activeIndex: 3,
      totalFileItems: 5,
      interestItemsCount: 0,
      isFetching: false,
    }),
    true,
  );
  assert.equal(
    shouldTransitionFileToInterests({
      feedMode: 'DOCUMENT_MODE',
      activeIndex: 4,
      totalFileItems: 5,
      isStreamingFile: false,
    }),
    true,
  );
  assert.equal(
    shouldTransitionFileToInterests({
      feedMode: 'INTEREST_MODE',
      activeIndex: 4,
      totalFileItems: 5,
      isStreamingFile: false,
    }),
    false,
  );
});

// ============================================================================
// 2. Cross-Session Seen History & Rare Reappearance Rule
// ============================================================================

test('Per-user persisted seenVideoIds store deduplicates and merges cleanly', () => {
  clearPersistedSeenMemoryCache();
  recordPersistedSeenVideoId('user-a', 'ext00000001');
  recordPersistedSeenVideoId('user-a', 'ext00000002');
  recordPersistedSeenVideoId('user-a', 'yt:ext00000001'); // normalized duplicate
  assert.deepEqual(loadPersistedSeenVideoIds('user-a'), ['ext00000002', 'ext00000001']);

  mergePersistedSeenVideoIds('user-a', ['ext00000003', 'ext00000002']);
  assert.deepEqual(loadPersistedSeenVideoIds('user-a'), [
    'ext00000001',
    'ext00000003',
    'ext00000002',
  ]);
  // Isolated per user
  assert.deepEqual(loadPersistedSeenVideoIds('user-b'), []);
});

test('SQLite EduScrollStore persists cross-session seenVideoIds and orders cached short videos by recency', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eduscroll-seen-test-'));
  const dbPath = path.join(tmpDir, 'test.sqlite');
  const testStore = new EduScrollStore(dbPath);
  try {
    const user = testStore.createUser({
      email: 'fresh@eduscroll.test',
      displayName: 'Fresh Learner',
      preferredLocale: 'en',
      passwordHash: 'hash',
      passwordSalt: 'salt',
    });

    const older = testStore.upsertVideo(
      makeVideo(1, { publishedAt: '2022-05-01T00:00:00.000Z' }),
    );
    const recent = testStore.upsertVideo(
      makeVideo(2, { publishedAt: '2026-12-01T00:00:00.000Z' }),
    );

    const cachedOrdered = testStore.listCachedShortVideos(120, 10);
    assert.equal(cachedOrdered[0]!.externalVideoId, recent.externalVideoId);
    assert.equal(cachedOrdered[1]!.externalVideoId, older.externalVideoId);

    const recorded = testStore.markVideosSeen(user.id, [
      { videoId: older.id, externalVideoId: older.externalVideoId, surface: 'reels' },
      { externalVideoId: 'extManual999', surface: 'reels' },
    ]);
    assert.equal(recorded, 2);

    const seenList = testStore.listSeenExternalVideoIds(user.id);
    assert.ok(seenList.includes(older.externalVideoId));
    assert.ok(seenList.includes('extManual999'));
    assert.equal(testStore.getSeenHistoryCount(user.id), 2);

    // Liked & saved lookups for rare reappearance eligibility
    testStore.upsertFeedback({ userId: user.id, video: older, reaction: 'LIKE' });
    testStore.saveVideoForUser({
      userId: user.id,
      videoId: recent.id,
      originSessionId: null,
      preservedSourceTitle: 'Interest Feed',
      preservedTopicLabel: 'Machine Learning',
    });
    assert.deepEqual(testStore.listLikedExternalVideoIds(user.id), [older.externalVideoId]);
    assert.deepEqual(testStore.listSavedExternalVideoIds(user.id), [recent.externalVideoId]);
  } finally {
    testStore.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Re-entry excludes previously seen ordinary videos and enforces strict <= 1-in-15..20 rare reappearance for liked/saved/followed only', () => {
  const prefs = {
    ...createDefaultUserPreferences('user-fresh', 'en'),
    academicSpecialization: 'Artificial Intelligence & Data Science',
    selectedInterests: ['Machine Learning', 'Algorithms & Data Structures'],
  };
  const nowMs = Date.parse('2026-12-08T12:00:00.000Z');

  // 5 videos seen previously (none liked/saved/followed) + 10 unseen fresh videos
  const seenOrdinary = [1, 2, 3, 4, 5].map((i) => ({
    video: makeVideo(i, { channelTitle: `OrdinaryChannel ${i}` }),
  }));
  const freshUnseen = [6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map((i) => ({
    video: makeVideo(i, { channelTitle: `FreshChannel ${i}` }),
  }));
  const seenSet = new Set(seenOrdinary.map((c) => c.video.externalVideoId));

  const rankedFresh = scoreAndRankInterestCandidates({
    candidates: [...seenOrdinary, ...freshUnseen],
    preferences: prefs,
    seenVideoIds: seenSet,
    dailySeed: '2026-12-08:user-fresh:reels',
    surface: 'reels',
    page: 1,
    seenHistoryOffset: 5,
    nowMs,
    limit: 5,
  });

  assert.equal(rankedFresh.length, 5);
  for (const item of rankedFresh) {
    assert.equal(
      seenSet.has(item.video.externalVideoId),
      false,
      `Ordinary seen video ${item.video.externalVideoId} must never reappear on fresh re-entry`,
    );
  }

  // Verify eligibility rules directly
  const likedSeenVideo = makeVideo(101, { channelTitle: 'Normal Creator' });
  const savedSeenVideo = makeVideo(102, { channelTitle: 'Another Creator' });
  const followedSeenVideo = makeVideo(103, { channelTitle: '3Blue1Brown' });
  const unengagedSeenVideo = makeVideo(104, { channelTitle: 'Random Channel' });
  const rareContext = {
    seenVideoIds: new Set([
      likedSeenVideo.externalVideoId,
      savedSeenVideo.externalVideoId,
      followedSeenVideo.externalVideoId,
      unengagedSeenVideo.externalVideoId,
    ]),
    likedVideoIds: new Set([likedSeenVideo.externalVideoId]),
    savedVideoIds: new Set([savedSeenVideo.externalVideoId]),
    followedChannelsNormalized: new Set(['3blue1brown']),
  };
  assert.equal(isRareReappearanceEligible(likedSeenVideo, rareContext), true);
  assert.equal(isRareReappearanceEligible(savedSeenVideo, rareContext), true);
  assert.equal(isRareReappearanceEligible(followedSeenVideo, rareContext), true);
  assert.equal(isRareReappearanceEligible(unengagedSeenVideo, rareContext), false);

  // Verify mathematical rarity across 180 simulated delivered videos (batches of 3)
  assert.ok(RARE_REAPPEARANCE_INTERVAL >= 15 && RARE_REAPPEARANCE_INTERVAL <= 20);
  let totalRareTriggers = 0;
  let totalVideosSimulated = 0;
  for (let batch = 0; batch < 60; batch++) {
    const page = batch + 1;
    const slot = resolveRareReappearanceSlot({
      seed: '2026-12-08:user-fresh:reels',
      batchSize: 3,
      page,
      seenHistoryOffset: batch * 3,
    });
    if (page === 1) {
      // Fresh session slot 0 must NEVER be a reappearance
      assert.notEqual(slot, 0);
    }
    if (slot !== null) {
      totalRareTriggers += 1;
    }
    totalVideosSimulated += 3;
  }
  const rate = totalRareTriggers / totalVideosSimulated;
  assert.ok(totalRareTriggers >= 1, 'Liked/saved/followed videos should occasionally reappear');
  assert.ok(
    rate <= 1 / 15,
    `Rare reappearance rate must be at most 1 in 15 (got ${totalRareTriggers}/${totalVideosSimulated} = ${(rate * 100).toFixed(2)}%)`,
  );
});

// ============================================================================
// 3. Daily Dynamic Home Feed & Recency Priority
// ============================================================================

test('Daily seed rotates Home discovery queries and feed order across days while remaining stable within a day', () => {
  assert.equal(getLocalDailyDateKey(new Date(2026, 11, 8)), '2026-12-08');

  const prefs = {
    ...createDefaultUserPreferences('user-daily', 'en'),
    academicSpecialization: 'Computer Science',
    selectedInterests: [
      'Machine Learning',
      'Database Systems',
      'Web Development',
      'System Design',
      'Cybersecurity & Networks',
    ],
  };

  const day1Queries = buildInterestDiscoveryQueries(prefs, 1, 3, {
    dailySeed: '2026-12-08:user-daily:home',
  });
  const day1QueriesRepeat = buildInterestDiscoveryQueries(prefs, 1, 3, {
    dailySeed: '2026-12-08:user-daily:home',
  });
  const day2Queries = buildInterestDiscoveryQueries(prefs, 1, 3, {
    dailySeed: '2026-12-09:user-daily:home',
  });

  assert.deepEqual(day1Queries, day1QueriesRepeat);
  assert.notDeepEqual(day1Queries, day2Queries);

  // Build 12 equally-recent matching candidates and verify daily rotation changes ranking across days
  const nowMs = Date.parse('2026-12-08T12:00:00.000Z');
  const candidates = Array.from({ length: 12 }, (_, idx) => ({
    video: makeVideo(idx + 1, {
      title: `Machine Learning & System Design Short #${idx + 1} Explained`,
      channelId: `ch-unique-${idx}`,
      channelTitle: `Creator ${idx}`,
      publishedAt: '2026-11-28T00:00:00.000Z',
    }),
  }));

  const day1Feed = scoreAndRankInterestCandidates({
    candidates,
    preferences: prefs,
    dailySeed: '2026-12-08:user-daily:home',
    surface: 'home',
    nowMs,
    limit: 8,
  }).map((c) => c.video.externalVideoId);

  const day2Feed = scoreAndRankInterestCandidates({
    candidates,
    preferences: prefs,
    dailySeed: '2026-12-09:user-daily:home',
    surface: 'home',
    nowMs,
    limit: 8,
  }).map((c) => c.video.externalVideoId);

  assert.notDeepEqual(day1Feed, day2Feed);
});

test('Recency priority ranks recently published videos strongly above older equally-relevant videos', () => {
  const nowMs = Date.parse('2026-12-08T12:00:00.000Z');
  const scoreRecent = evaluateRecencyPriorityScore('2026-11-28T00:00:00.000Z', nowMs);
  const scoreQuarter = evaluateRecencyPriorityScore('2026-09-20T00:00:00.000Z', nowMs);
  const scoreOld = evaluateRecencyPriorityScore('2021-01-10T00:00:00.000Z', nowMs);

  assert.ok(scoreRecent > scoreQuarter, `Expected ${scoreRecent} > ${scoreQuarter}`);
  assert.ok(scoreQuarter > scoreOld + 30, `Expected ${scoreQuarter} >> ${scoreOld}`);

  const prefs = {
    ...createDefaultUserPreferences('user-recency', 'en'),
    academicSpecialization: 'Computer Science',
    selectedInterests: ['Machine Learning'],
  };

  const oldVideo = makeVideo(1, {
    title: 'Machine Learning Explained in 1 Minute',
    channelId: 'ch-old',
    channelTitle: 'Edu Academy A',
    publishedAt: '2020-03-15T00:00:00.000Z',
  });
  const newVideo = makeVideo(2, {
    title: 'Machine Learning Explained in 1 Minute',
    channelId: 'ch-new',
    channelTitle: 'Edu Academy B',
    publishedAt: '2026-11-30T00:00:00.000Z',
  });

  const ranked = scoreAndRankInterestCandidates({
    candidates: [{ video: oldVideo }, { video: newVideo }],
    preferences: prefs,
    preferRecent: true,
    nowMs,
    limit: 5,
  });

  assert.equal(ranked.length, 2);
  assert.equal(ranked[0]!.video.externalVideoId, newVideo.externalVideoId);
  assert.ok(ranked[0]!.score > ranked[1]!.score);
});
