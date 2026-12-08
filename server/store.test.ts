import assert from 'node:assert/strict';
import test from 'node:test';
import { ThinkingLevel } from '@google/genai';
import {
  getCandidateAnalysisModels,
  getThinkingLevelForModel,
  isQuotaExhaustedError,
  resolveGeminiModel,
} from './modules/ai-analysis.ts';
import { hashPassword, verifyPassword } from './modules/identity.ts';
import { type AppRequest, csrfProtectionMiddleware, isBlockedIpAddress } from './modules/shared.ts';
import {
  buildExpansionQueries,
  buildShortsQuery,
  isLikelyVerticalShort,
  parseIso8601Duration,
} from './modules/video-discovery.ts';
import { DEFAULT_LOCAL_DB_PATH, EduScrollStore, SCHEMA_SQL_PATH } from './store.ts';

test('DEC-057 SSRF IP blocklist rejects loopback, RFC1918, cloud metadata, IPv6 ULA, and IPv4-mapped IPv6', () => {
  assert.equal(isBlockedIpAddress('127.0.0.1'), true);
  assert.equal(isBlockedIpAddress('10.0.0.5'), true);
  assert.equal(isBlockedIpAddress('172.16.10.2'), true);
  assert.equal(isBlockedIpAddress('192.168.1.10'), true);
  assert.equal(isBlockedIpAddress('169.254.169.254'), true);
  assert.equal(isBlockedIpAddress('::1'), true);
  assert.equal(isBlockedIpAddress('fc00::1'), true);
  assert.equal(isBlockedIpAddress('fe80::1'), true);
  assert.equal(isBlockedIpAddress('::ffff:127.0.0.1'), true);

  // Public routable IPs allowed
  assert.equal(isBlockedIpAddress('198.35.26.96'), false); // Wikipedia public IP
  assert.equal(isBlockedIpAddress('8.8.8.8'), false);
});

test('DEC-060 scrypt password hashing verifies correct passwords and rejects mismatches', () => {
  const { hash, salt } = hashPassword('StudyPass2026!');
  assert.equal(verifyPassword('StudyPass2026!', salt, hash), true);
  assert.equal(verifyPassword('WrongPass2026!', salt, hash), false);
});

test('parseIso8601Duration accurately parses YouTube durations', () => {
  assert.equal(parseIso8601Duration('PT4M13S'), 253);
  assert.equal(parseIso8601Duration('PT58S'), 58);
  assert.equal(parseIso8601Duration('PT1H2M5S'), 3725);
  assert.equal(parseIso8601Duration('INVALID'), 0);
});

test('DEC-009 Saved videos survive hard deletion of their origin source & study session', () => {
  const memStore = new EduScrollStore(null);
  const { hash, salt } = hashPassword('Secret1234');
  const user = memStore.createUser({
    email: 'amina@example.edu',
    displayName: 'Amina',
    preferredLocale: 'en',
    passwordHash: hash,
    passwordSalt: salt,
  });

  const { session } = memStore.createSourceAndSession({
    userId: user.id,
    sourceType: 'URL',
    title: 'Cellular Respiration Lecture',
    originalUrl: 'https://en.wikipedia.org/wiki/Cellular_respiration',
  });

  const video = memStore.upsertVideo({
    provider: 'YOUTUBE',
    externalVideoId: 'abc123XYZ89',
    title: 'ATP & Glycolysis in 4 Minutes',
    description: 'Short study clip.',
    channelId: 'ch-bio',
    channelTitle: 'BioLab',
    thumbnailUrl: 'https://i.ytimg.com/vi/abc123XYZ89/hqdefault.jpg',
    durationSeconds: 240,
    language: 'en',
    publishedAt: new Date().toISOString(),
    viewCount: 10_000,
    embeddable: true,
    externalUrl: 'https://www.youtube.com/watch?v=abc123XYZ89',
    cachedAt: new Date().toISOString(),
  });

  memStore.saveVideoForUser({
    userId: user.id,
    videoId: video.id,
    originSessionId: session.id,
    preservedSourceTitle: 'Cellular Respiration Lecture',
    preservedTopicLabel: 'Cellular Respiration',
  });

  // Hard delete session & source
  const deleted = memStore.deleteSessionAndSourceForUser(user.id, session.id);
  assert.equal(deleted, true);
  assert.equal(memStore.getSessionForUser(user.id, session.id), undefined);

  // Saved video MUST survive with originSessionId === null and preserved snapshots intact
  const saved = memStore.listSavedVideosForUser(user.id);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].originSessionId, null);
  assert.equal(saved[0].preservedSourceTitle, 'Cellular Respiration Lecture');
  assert.equal(saved[0].preservedTopicLabel, 'Cellular Respiration');
  assert.ok(memStore.getVideoById(saved[0].videoId));
});

test('DEC-027 single-row feedback enforces LIKE/DISLIKE mutual exclusion, DEC-029 quota circuit breaker, DEC-035 idempotency', () => {
  const memStore = new EduScrollStore(null);
  const { hash, salt } = hashPassword('Secret1234');
  const user = memStore.createUser({
    email: 'omar@example.edu',
    displayName: 'Omar',
    preferredLocale: 'ar',
    passwordHash: hash,
    passwordSalt: salt,
  });

  const video = memStore.upsertVideo({
    provider: 'YOUTUBE',
    externalVideoId: 'xyz987ABC12',
    title: 'شرح البحث الثنائي',
    description: 'مقطع تعليمي قصير',
    channelId: 'ch-cs-ar',
    channelTitle: 'CS Arabic',
    thumbnailUrl: 'https://i.ytimg.com/vi/xyz987ABC12/hqdefault.jpg',
    durationSeconds: 210,
    language: 'ar',
    publishedAt: new Date().toISOString(),
    viewCount: 8_000,
    embeddable: true,
    externalUrl: 'https://www.youtube.com/watch?v=xyz987ABC12',
    cachedAt: new Date().toISOString(),
  });

  memStore.upsertFeedback({ userId: user.id, video, reaction: 'LIKE' });
  assert.equal(memStore.getViewerState(user.id, video.id).reaction, 'LIKE');
  memStore.upsertFeedback({ userId: user.id, video, reaction: 'DISLIKE', isCompleted: true });
  const state = memStore.getViewerState(user.id, video.id);
  assert.equal(state.reaction, 'DISLIKE');
  assert.equal(state.isCompleted, true);
  assert.equal(memStore.getUserFeedbackHistory(user.id).length, 1);

  // Quota circuit breaker (DEC-029)
  assert.equal(memStore.getQuotaCircuitMode('2026-11-29').mode, 'NORMAL');
  memStore.recordQuotaUsage(8100, '2026-11-29');
  assert.equal(memStore.getQuotaCircuitMode('2026-11-29').mode, 'CONSERVATION');
  memStore.recordQuotaUsage(1500, '2026-11-29');
  assert.equal(memStore.getQuotaCircuitMode('2026-11-29').mode, 'CACHE_ONLY');

  // Idempotency key replay (DEC-035)
  memStore.saveIdempotencyRecord(user.id, 'idem-key-1', 202, { data: { sessionId: 's-1' } });
  const replay = memStore.getIdempotencyRecord(user.id, 'idem-key-1');
  assert.equal(replay?.statusCode, 202);
  assert.deepEqual(replay?.payload, { data: { sessionId: 's-1' } });
  memStore.close();
});

test('SQLite development database persists data across restarts and reports version', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eduscroll-sqlite-'));
  const dbFile = path.join(tmpDir, 'dev.sqlite');

  assert.equal(path.relative(process.cwd(), DEFAULT_LOCAL_DB_PATH), path.join('db', 'eduscroll.dev.sqlite'));
  assert.equal(fs.existsSync(SCHEMA_SQL_PATH), true);

  try {
    const first = new EduScrollStore(dbFile);
    const info = first.ping();
    assert.equal(info.engine, 'sqlite');
    assert.ok(info.version.length > 0);
    const { hash, salt } = hashPassword('PersistTest2026');
    const created = first.createUser({
      email: 'persist@university.edu',
      displayName: 'Layla',
      preferredLocale: 'ar',
      passwordHash: hash,
      passwordSalt: salt,
    });
    first.close();

    // Re-open the same SQLite file to confirm durable persistence
    const reopened = new EduScrollStore(dbFile);
    const found = reopened.findUserByEmail('persist@university.edu');
    assert.equal(found?.id, created.id);
    assert.equal(found?.displayName, 'Layla');
    assert.equal(found?.preferredLocale, 'ar');
    reopened.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DEC-056 CSRF middleware allows Cloud Run proxy origins and blocks cross-site/headerless requests', () => {
  const prevAppUrl = process.env.APP_URL;
  process.env.APP_URL = 'MY_APP_URL';

  function runCsrf(headers: Record<string, string>) {
    let nextCalled = false;
    let statusCode = 200;
    const req = { method: 'POST', headers, locale: 'en' } as unknown as AppRequest;
    const res = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json() {
        return this;
      },
    } as never;
    csrfProtectionMiddleware(req, res, () => {
      nextCalled = true;
    });
    return { nextCalled, statusCode };
  }

  try {
    // 1. Cloud Run X-Forwarded-Host with :443 and placeholder APP_URL succeeds
    const proxyOk = runCsrf({
      'x-eduscroll-client': 'web',
      host: 'localhost:3000',
      'x-forwarded-host': 'ais-dev-demo.europe-west2.run.app:443',
      origin: 'https://ais-dev-demo.europe-west2.run.app',
    });
    assert.equal(proxyOk.nextCalled, true);

    // 2. Browser Fetch Metadata same-origin passes even if proxy rewrites Host without X-Forwarded-Host
    const fetchSiteOk = runCsrf({
      'x-eduscroll-client': 'web',
      host: 'localhost:3000',
      origin: 'https://ais-dev-demo.europe-west2.run.app',
      'sec-fetch-site': 'same-origin',
    });
    assert.equal(fetchSiteOk.nextCalled, true);

    // 3. Cross-site attacker origin is rejected with 403
    const crossSiteBlocked = runCsrf({
      'x-eduscroll-client': 'web',
      host: 'ais-dev-demo.europe-west2.run.app',
      origin: 'https://evil.example',
      'sec-fetch-site': 'cross-site',
    });
    assert.equal(crossSiteBlocked.nextCalled, false);
    assert.equal(crossSiteBlocked.statusCode, 403);

    // 4. Missing X-EduScroll-Client header is rejected with 403
    const missingHeaderBlocked = runCsrf({
      host: 'localhost:3000',
      origin: 'http://localhost:3000',
    });
    assert.equal(missingHeaderBlocked.nextCalled, false);
    assert.equal(missingHeaderBlocked.statusCode, 403);
  } finally {
    if (prevAppUrl === undefined) {
      delete process.env.APP_URL;
    } else {
      process.env.APP_URL = prevAppUrl;
    }
  }
});

test('resolveGeminiModel upgrades legacy and Gemini Flash overrides to gemini-4-hydrogen', () => {
  assert.equal(resolveGeminiModel(undefined), 'gemini-4-hydrogen');
  assert.equal(resolveGeminiModel(''), 'gemini-4-hydrogen');
  assert.equal(resolveGeminiModel('gemini-flash'), 'gemini-4-hydrogen');
  assert.equal(resolveGeminiModel('gemini-4-flash'), 'gemini-4-hydrogen');
  assert.equal(resolveGeminiModel('gemini-3.8-flash'), 'gemini-4-hydrogen');
  assert.equal(resolveGeminiModel('gemini-2.5-flash'), 'gemini-4-hydrogen');
  assert.equal(resolveGeminiModel('models/gemini-2.5-flash'), 'gemini-4-hydrogen');
  assert.equal(resolveGeminiModel('gemini-2.0-flash'), 'gemini-4-hydrogen');
  assert.equal(resolveGeminiModel('gemini-1.5-flash'), 'gemini-4-hydrogen');
  assert.equal(resolveGeminiModel('gemini-4-hydrogen'), 'gemini-4-hydrogen');

  assert.deepEqual(getCandidateAnalysisModels(undefined), ['gemini-4-hydrogen', 'gemini-3.1-flash-lite']);
  assert.equal(getThinkingLevelForModel('gemini-4-hydrogen', 'extraction'), ThinkingLevel.MEDIUM);
  assert.equal(getThinkingLevelForModel('gemini-4-hydrogen', 'scoring'), ThinkingLevel.LOW);
  assert.equal(getThinkingLevelForModel('gemini-3.1-flash-lite', 'extraction'), ThinkingLevel.MINIMAL);
  assert.equal(isQuotaExhaustedError(new Error('{"error":{"code":429,"status":"RESOURCE_EXHAUSTED"}}')), true);
  assert.equal(isQuotaExhaustedError(new Error('Network timeout')), false);
});

test('buildExpansionQueries rotates source concepts across pages and respects Arabic/concept filters', () => {
  const analysis = {
    summary: 'A clear academic overview of photosynthesis covering light reactions and the Calvin cycle.',
    topic: 'Photosynthesis',
    subtopics: ['Chloroplast Structure', 'Carbon Fixation'],
    concepts: ['Light-Dependent Reactions', 'Calvin Cycle', 'ATP Synthesis', 'Chlorophyll'],
    keywords: ['photosynthesis', 'chlorophyll', 'atp', 'calvin'],
    learningObjectives: ['Explain light reactions', 'Summarize the Calvin cycle'],
    difficulty: 'INTERMEDIATE' as const,
    language: 'en' as const,
    searchQueries: [
      { query: 'photosynthesis explained', language: 'en' as const, conceptTarget: 'Light-Dependent Reactions' },
      { query: 'calvin cycle tutorial', language: 'en' as const, conceptTarget: 'Calvin Cycle' },
    ],
  };

  const p1 = buildExpansionQueries(analysis, 1);
  const p2 = buildExpansionQueries(analysis, 2);
  assert.equal(p1.length, 2);
  assert.equal(p2.length, 2);
  assert.notEqual(p1[0].conceptTarget, p2[0].conceptTarget);

  const filtered = buildExpansionQueries(analysis, 1, 'Calvin Cycle');
  assert.equal(filtered.length, 2);
  assert.ok(filtered.every((q) => q.conceptTarget === 'Calvin Cycle'));

  const arQueries = buildExpansionQueries({ ...analysis, topic: 'التمثيل الضوئي', language: 'ar' }, 1);
  assert.ok(arQueries.length >= 1);
  assert.equal(arQueries[0].language, 'ar');
});

test('appendSessionRecommendations deduplicates existing videos and increments rankPosition monotonically', () => {
  const memStore = new EduScrollStore(null);
  const { hash, salt } = hashPassword('AppendPass2026!');
  const user = memStore.createUser({
    email: 'scroll@example.edu',
    displayName: 'Scroll Learner',
    preferredLocale: 'ar',
    passwordHash: hash,
    passwordSalt: salt,
  });
  const { session } = memStore.createSourceAndSession({
    userId: user.id,
    sourceType: 'URL',
    title: 'Photosynthesis',
    originalUrl: 'https://en.wikipedia.org/wiki/Photosynthesis',
  });

  const makeVideo = (extId: string, title: string) =>
    memStore.upsertVideo({
      provider: 'YOUTUBE',
      externalVideoId: extId,
      title,
      description: 'Short explainer',
      channelId: 'ch-1',
      channelTitle: 'EduChannel',
      thumbnailUrl: `https://i.ytimg.com/vi/${extId}/hqdefault.jpg`,
      durationSeconds: 180,
      language: 'en',
      publishedAt: new Date().toISOString(),
      viewCount: 5000,
      embeddable: true,
      externalUrl: `https://www.youtube.com/watch?v=${extId}`,
      cachedAt: new Date().toISOString(),
    });

  const v1 = makeVideo('vid00000001', 'Clip 1');
  const v2 = makeVideo('vid00000002', 'Clip 2');
  const v3 = makeVideo('vid00000003', 'Clip 3');

  memStore.replaceSessionRecommendations(session.id, [
    {
      videoId: v1.id,
      rankPosition: 1,
      scoreBase: 0.88,
      feedbackDelta: 0,
      scoreFinal: 0.88,
      relevanceScore: 0.9,
      matchedConcept: 'Calvin Cycle',
      reasonShort: 'Intro clip',
      isFallbackLanguage: false,
    },
  ]);

  // Append includes duplicate v1 plus new v2 and v3
  const appended = memStore.appendSessionRecommendations(session.id, [
    {
      videoId: v1.id,
      scoreBase: 0.85,
      feedbackDelta: 0,
      scoreFinal: 0.85,
      relevanceScore: 0.85,
      matchedConcept: 'Calvin Cycle',
      reasonShort: 'Duplicate clip',
      isFallbackLanguage: false,
    },
    {
      videoId: v2.id,
      scoreBase: 0.82,
      feedbackDelta: 0,
      scoreFinal: 0.82,
      relevanceScore: 0.84,
      matchedConcept: 'ATP Synthesis',
      reasonShort: 'New clip 2',
      isFallbackLanguage: false,
    },
    {
      videoId: v3.id,
      scoreBase: 0.79,
      feedbackDelta: 0,
      scoreFinal: 0.79,
      relevanceScore: 0.8,
      matchedConcept: 'Chlorophyll',
      reasonShort: 'New clip 3',
      isFallbackLanguage: false,
    },
  ]);

  assert.equal(appended.length, 2);
  assert.deepEqual(
    appended.map((r) => r.rankPosition),
    [2, 3],
  );
  assert.equal(memStore.listRecommendationsForSession(session.id).length, 3);
  memStore.close();
});

test('isLikelyVerticalShort and buildShortsQuery prioritize short vertical educational Reels', () => {
  assert.equal(
    isLikelyVerticalShort({ title: 'Photosynthesis in 45s #shorts', description: '', durationSeconds: 45 }),
    true,
  );
  assert.equal(
    isLikelyVerticalShort({ title: 'شرح سريع', description: '#ريلز تعليمي', durationSeconds: 95 }),
    true,
  );
  assert.equal(
    isLikelyVerticalShort({ title: 'Quick ATP recap', description: 'No hashtag', durationSeconds: 58 }),
    true,
  );
  assert.equal(
    isLikelyVerticalShort({ title: 'Full lecture on chloroplasts', description: 'Deep dive', durationSeconds: 360 }),
    false,
  );

  const spec = { query: 'calvin cycle explained', language: 'en' as const, conceptTarget: 'Calvin Cycle' };
  assert.equal(buildShortsQuery(spec).query, 'calvin cycle explained #shorts');
  assert.equal(buildShortsQuery({ ...spec, query: 'calvin cycle #shorts' }).query, 'calvin cycle #shorts');
});

test('Advanced recommendation tables persist preferences, reusable document profiles, embeddings, interactions, and feed transitions', () => {
  const memStore = new EduScrollStore(null);
  const { hash, salt } = hashPassword('RecEngine2026!');
  const user = memStore.createUser({
    email: 'rec@university.edu',
    displayName: 'Nadia',
    preferredLocale: 'en',
    passwordHash: hash,
    passwordSalt: salt,
  });

  // 1. User preferences defaults & upsert
  const initialPrefs = memStore.getUserPreferences(user.id);
  assert.equal(initialPrefs.contentPreferences.maxDurationSeconds, 120);
  const updatedPrefs = memStore.upsertUserPreferences(user.id, {
    academicSpecialization: 'Computer Science',
    selectedInterests: ['Database Systems', 'Machine Learning'],
    preferredLearningTopics: ['SQL Indexes'],
    excludedTopics: ['Finance'],
    contentPreferences: { maxDurationSeconds: 90 },
    recommendationSettings: { diversityLevel: 'HIGH', excludeWatchedVideos: true },
  });
  assert.equal(updatedPrefs.academicSpecialization, 'Computer Science');
  assert.deepEqual(updatedPrefs.selectedInterests, ['Database Systems', 'Machine Learning']);
  assert.equal(updatedPrefs.contentPreferences.maxDurationSeconds, 90);
  assert.equal(memStore.getUserPreferences(user.id).recommendationSettings.diversityLevel, 'HIGH');

  // 2. Document profile content-hash reuse & embedding persistence
  memStore.upsertDocumentProfile(
    {
      contentHash: 'sha256-doc-reuse-test',
      primaryTopic: 'Database Systems',
      topics: ['Database Systems', 'SQL'],
      subtopics: ['SQL Indexes'],
      concepts: ['B-Tree Index'],
      keywords: ['sql', 'btree'],
      prerequisites: ['Data Structures'],
      language: 'en',
      confidence: 0.91,
      embedding: [0.25, 0.5, 0.75],
      embeddingModel: 'gemini-embedding-2',
    },
    null,
  );
  const cachedDoc = memStore.getDocumentProfileByHash('sha256-doc-reuse-test');
  assert.ok(cachedDoc);
  assert.equal(cachedDoc.profile.primaryTopic, 'Database Systems');
  assert.deepEqual(cachedDoc.profile.embedding, [0.25, 0.5, 0.75]);

  // 3. Video embeddings & strict <=120s cached short videos filter
  const shortVid = memStore.upsertVideo({
    provider: 'YOUTUBE',
    externalVideoId: 'shrt0000001',
    title: 'SQL Indexes in 60s',
    description: 'B-Tree overview.',
    channelId: 'ch-sql',
    channelTitle: 'SQL Academy',
    thumbnailUrl: 'https://i.ytimg.com/vi/shrt0000001/hqdefault.jpg',
    durationSeconds: 60,
    language: 'en',
    publishedAt: new Date().toISOString(),
    viewCount: 1000,
    embeddable: true,
    externalUrl: 'https://www.youtube.com/watch?v=shrt0000001',
    cachedAt: new Date().toISOString(),
  });
  memStore.upsertVideo({
    provider: 'YOUTUBE',
    externalVideoId: 'long0000002',
    title: 'Full 10 Minute SQL Course',
    description: 'Long form.',
    channelId: 'ch-sql',
    channelTitle: 'SQL Academy',
    thumbnailUrl: 'https://i.ytimg.com/vi/long0000002/hqdefault.jpg',
    durationSeconds: 600,
    language: 'en',
    publishedAt: new Date().toISOString(),
    viewCount: 1000,
    embeddable: true,
    externalUrl: 'https://www.youtube.com/watch?v=long0000002',
    cachedAt: new Date().toISOString(),
  });

  memStore.upsertVideoEmbedding(shortVid.id, 'gemini-embedding-2', [0.3, 0.6, 0.7]);
  assert.deepEqual(memStore.getVideoEmbedding(shortVid.id)?.embedding, [0.3, 0.6, 0.7]);
  const shortList = memStore.listCachedShortVideos(120, 20);
  assert.equal(shortList.length, 1);
  assert.equal(shortList[0].externalVideoId, 'shrt0000001');

  // 4. Structured interactions & feed session transitions
  const interaction = memStore.recordVideoInteraction({
    userId: user.id,
    videoId: shortVid.id,
    eventType: 'NOT_INTERESTED',
    watchSeconds: 4.5,
  });
  assert.equal(interaction.eventType, 'NOT_INTERESTED');
  assert.equal(memStore.listVideoInteractions(user.id).length, 1);

  const feedSession = memStore.getFeedSessionForUser(user.id);
  assert.equal(feedSession.currentMode, 'INTEREST_MODE');
  memStore.recordFeedModeTransition({
    feedSessionId: feedSession.id,
    userId: user.id,
    fromMode: 'DOCUMENT_MODE',
    toMode: 'INTEREST_MODE',
    reason: 'LOW_RELEVANCE_CONFIRMED',
    batchAvgRelevance: 42.5,
    candidateCount: 3,
    notificationEn: 'Switched to interests',
    notificationAr: 'تم الانتقال للاهتمامات',
  });
  const transitions = memStore.listFeedModeTransitions(user.id);
  assert.equal(transitions.length, 1);
  assert.equal(transitions[0].reason, 'LOW_RELEVANCE_CONFIRMED');
  memStore.close();
});

test('store persists and returns boolean isVertical for vertical Shorts and horizontal videos', () => {
  const memStore = new EduScrollStore(':memory:');
  try {
    const vertical = memStore.upsertVideo({
      provider: 'YOUTUBE',
      externalVideoId: 'VertStore01',
      title: 'DNA Replication in 45 Seconds #Shorts',
      description: 'Quick overview',
      channelId: 'ch-vert',
      channelTitle: 'BioShorts',
      thumbnailUrl: 'https://i.ytimg.com/vi/VertStore01/hqdefault.jpg',
      durationSeconds: 45,
      language: 'en',
      publishedAt: '2026-01-01T00:00:00.000Z',
      viewCount: 1200,
      embeddable: true,
      externalUrl: 'https://www.youtube.com/shorts/VertStore01',
      embedUrl: 'https://www.youtube-nocookie.com/embed/VertStore01',
      isVertical: true,
      cachedAt: '2026-01-01T00:00:00.000Z',
    });

    const horizontal = memStore.upsertVideo({
      provider: 'YOUTUBE',
      externalVideoId: 'HorzStore02',
      title: 'Linear Algebra Foundations',
      description: 'Standard 16:9 video',
      channelId: 'ch-horz',
      channelTitle: 'MathVisuals',
      thumbnailUrl: 'https://i.ytimg.com/vi/HorzStore02/hqdefault.jpg',
      durationSeconds: 90,
      language: 'en',
      publishedAt: '2026-01-01T00:00:00.000Z',
      viewCount: 4500,
      embeddable: true,
      externalUrl: 'https://www.youtube.com/watch?v=HorzStore02',
      embedUrl: 'https://www.youtube-nocookie.com/embed/HorzStore02',
      isVertical: false,
      cachedAt: '2026-01-01T00:00:00.000Z',
    });

    assert.equal(vertical.isVertical, true);
    assert.equal(horizontal.isVertical, false);
    assert.equal(memStore.getVideoById(vertical.id)?.isVertical, true);
    assert.equal(memStore.getVideoById(horizontal.id)?.isVertical, false);
  } finally {
    memStore.close();
  }
});





