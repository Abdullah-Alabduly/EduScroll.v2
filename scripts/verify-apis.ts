import '../server/env.ts';

import { EduScrollStore } from '../server/store.ts';
import {
  parseConfiguredYouTubeApiKeys,
  YouTubeDataApiAdapter,
} from '../server/modules/video-discovery.ts';
import {
  createFreeAiGateway,
  defaultAnalysisOrchestrator,
  GROQ_ALLOWED_FREE_MODELS,
  isOpenRouterFreeModelAllowed,
  OPENROUTER_FREE_MODEL,
} from '../src/services/ai/index.ts';
import { assembleSequentialFeed } from '../src/shared/sequential-curation.ts';

const YOUTUBE_VIDEO_ID_PATTERN = /^[a-zA-Z0-9_-]{11}$/;

const BINARY_SEARCH_PARAGRAPH =
  'Binary search is an efficient divide-and-conquer algorithm for finding a target value within a sorted array. ' +
  'At each step, binary search compares the target against the middle element of the active range. ' +
  'If the target matches the middle element, its index is returned immediately; if the target is smaller, ' +
  'the search continues in the lower half, and if larger, in the upper half. ' +
  'Halving the search space on every comparison yields O(log n) logarithmic time complexity and O(1) iterative space.';

interface CheckResult {
  id: string;
  name: string;
  passed: boolean;
  latencyMs: number;
  details: Record<string, unknown>;
  error?: string;
}

/**
 * Redacts all configured secret values and common credential patterns so keys
 * can never appear in console logs or error traces.
 */
function redactSecrets(input: string): string {
  let out = input;
  const candidateKeys = [
    process.env.GROQ_API_KEY,
    process.env.OPENROUTER_API_KEY,
    process.env.YOUTUBE_API_KEY,
    process.env.VITE_YOUTUBE_API_KEY,
    process.env.YOUTUBE_API_KEY_2,
    process.env.YOUTUBE_API_KEY_3,
    process.env.GEMINI_API_KEY,
  ];

  for (const raw of candidateKeys) {
    const trimmed = raw?.trim();
    if (trimmed && trimmed.length >= 6) {
      out = out.split(trimmed).join('[REDACTED]');
      const encoded = encodeURIComponent(trimmed);
      if (encoded !== trimmed) {
        out = out.split(encoded).join('[REDACTED]');
      }
    }
  }

  out = out
    .replace(/([?&]key=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/\bgsk_[A-Za-z0-9_-]+/g, '[REDACTED_GROQ_KEY]')
    .replace(/\bsk-or-[A-Za-z0-9_-]+/g, '[REDACTED_OR_KEY]')
    .replace(/\bAIza[A-Za-z0-9_-]+/g, '[REDACTED_YT_KEY]');

  return out;
}

function safeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return redactSecrets(raw);
}

interface TinyConceptExtraction {
  concept: string;
  complexity: string;
}

function validateTinyConcept(parsed: unknown): TinyConceptExtraction {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Expected a JSON object');
  }
  const obj = parsed as Record<string, unknown>;
  const concept = typeof obj.concept === 'string' ? obj.concept.trim() : '';
  const complexity = typeof obj.complexity === 'string' ? obj.complexity.trim() : '';
  if (!concept) {
    throw new Error('Missing non-empty "concept" string field');
  }
  return {
    concept,
    complexity: complexity || 'O(log n)',
  };
}

async function runTest1GroqFreeApi(): Promise<CheckResult> {
  const startMs = Date.now();
  const groqKey = process.env.GROQ_API_KEY?.trim() ?? '';
  if (!groqKey) {
    return {
      id: 'TEST_1_GROQ_FREE_API',
      name: 'Groq Free API (Direct Whitelisted Models)',
      passed: false,
      latencyMs: Date.now() - startMs,
      details: {},
      error: 'GROQ_API_KEY is missing in environment (.env.local / .env)',
    };
  }

  const gateway = createFreeAiGateway({
    env: {
      ...process.env,
      GROQ_API_KEY: groqKey,
      OPENROUTER_API_KEY: '', // Strictly test Groq directly with zero OpenRouter masking
    },
  });

  const modelSummaries: Array<Record<string, unknown>> = [];

  for (const model of GROQ_ALLOWED_FREE_MODELS) {
    const modelStart = Date.now();
    const res = await gateway.completeJson<TinyConceptExtraction>({
      agent: 'documentAnalyzer',
      stage: 'DOCUMENT_ANALYSIS',
      primaryModel: model,
      messages: [
        {
          role: 'system',
          content:
            'Extract the core algorithm concept into strict JSON only with shape {"concept":"...","complexity":"..."}. No prose or markdown.',
        },
        {
          role: 'user',
          content:
            'Binary search halves a sorted array on each comparison, achieving O(log n) time complexity.',
        },
      ],
      maxOutputTokens: 300,
      temperature: 0.1,
      validate: validateTinyConcept,
    });

    if (res.telemetry.provider !== 'groq') {
      throw new Error(`Expected provider === 'groq' for ${model}, got '${res.telemetry.provider}'`);
    }
    if (res.telemetry.fallbackUsed !== false) {
      throw new Error(`Expected fallbackUsed === false for ${model}, got true`);
    }
    if (res.telemetry.model !== model) {
      throw new Error(`Expected telemetry model '${model}', got '${res.telemetry.model}'`);
    }

    modelSummaries.push({
      model,
      httpStatus: 200,
      provider: res.telemetry.provider,
      fallbackUsed: res.telemetry.fallbackUsed,
      repairUsed: Boolean(res.telemetry.repairUsed),
      latencyMs: res.telemetry.latencyMs || Date.now() - modelStart,
      extractedConcept: res.data.concept,
      extractedComplexity: res.data.complexity,
    });
  }

  return {
    id: 'TEST_1_GROQ_FREE_API',
    name: 'Groq Free API (Direct Whitelisted Models)',
    passed: true,
    latencyMs: Date.now() - startMs,
    details: {
      modelsTested: modelSummaries,
    },
  };
}

async function fetchOpenRouterKeyUsage(apiKey: string): Promise<{ status: number; usage: number }> {
  const resp = await fetch('https://openrouter.ai/api/v1/key', {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/json',
    },
  });

  if (resp.status !== 200) {
    const bodyText = redactSecrets((await resp.text()).slice(0, 240));
    throw new Error(`GET /api/v1/key returned HTTP ${resp.status}: ${bodyText}`);
  }

  const json = (await resp.json()) as {
    data?: { usage?: number };
    usage?: number;
  };
  const rawUsage = json?.data?.usage ?? json?.usage ?? 0;
  const usage = typeof rawUsage === 'number' && Number.isFinite(rawUsage) ? rawUsage : Number(rawUsage) || 0;
  return { status: resp.status, usage };
}

async function runTest2OpenRouterFreeApi(): Promise<CheckResult> {
  const startMs = Date.now();
  const openRouterKey = process.env.OPENROUTER_API_KEY?.trim() ?? '';
  if (!openRouterKey) {
    return {
      id: 'TEST_2_OPENROUTER_FREE_API',
      name: 'OpenRouter Free API ($0 Cost Verification)',
      passed: false,
      latencyMs: Date.now() - startMs,
      details: {},
      error: 'OPENROUTER_API_KEY is missing in environment (.env.local / .env)',
    };
  }

  const before = await fetchOpenRouterKeyUsage(openRouterKey);

  const gateway = createFreeAiGateway({
    env: {
      ...process.env,
      GROQ_API_KEY: '', // Route directly to OpenRouter free chain
      OPENROUTER_API_KEY: openRouterKey,
      AI_ENFORCE_FREE_ONLY: 'true',
    },
  });

  const res = await gateway.completeJson<TinyConceptExtraction>({
    agent: 'documentAnalyzer',
    stage: 'DOCUMENT_ANALYSIS',
    primaryModel: GROQ_ALLOWED_FREE_MODELS[0],
    openRouterModel: OPENROUTER_FREE_MODEL,
    messages: [
      {
        role: 'system',
        content:
          'Extract the core concept into strict JSON only with shape {"concept":"...","complexity":"..."}. No prose or markdown.',
      },
      {
        role: 'user',
        content:
          'Merge sort divides an array into halves and merges sorted subarrays in O(n log n) time complexity.',
      },
    ],
    maxOutputTokens: 300,
    temperature: 0.1,
    validate: validateTinyConcept,
  });

  if (res.telemetry.provider !== 'openrouter') {
    throw new Error(`Expected provider === 'openrouter', got '${res.telemetry.provider}'`);
  }
  if (!isOpenRouterFreeModelAllowed(res.telemetry.model)) {
    throw new Error(`Expected free OpenRouter model, got '${res.telemetry.model}'`);
  }

  const after = await fetchOpenRouterKeyUsage(openRouterKey);
  const costDelta = Math.abs(after.usage - before.usage);

  if (costDelta !== 0) {
    throw new Error(
      `OpenRouter usage changed! usageBefore=${before.usage}, usageAfter=${after.usage}, delta=${costDelta}`,
    );
  }

  return {
    id: 'TEST_2_OPENROUTER_FREE_API',
    name: 'OpenRouter Free API ($0 Cost Verification)',
    passed: true,
    latencyMs: Date.now() - startMs,
    details: {
      keyCheckBeforeHttpStatus: before.status,
      chatHttpStatus: 200,
      keyCheckAfterHttpStatus: after.status,
      provider: res.telemetry.provider,
      model: res.telemetry.model,
      completionLatencyMs: res.telemetry.latencyMs,
      repairUsed: Boolean(res.telemetry.repairUsed),
      extractedConcept: res.data.concept,
      usageBeforeUsd: before.usage,
      usageAfterUsd: after.usage,
      costDeltaUsd: costDelta,
    },
  };
}

async function runTest3YouTubeApi(): Promise<CheckResult> {
  const startMs = Date.now();
  const configuredKeys = parseConfiguredYouTubeApiKeys(process.env);
  const ytKey = configuredKeys[0]?.key ?? '';
  if (!ytKey) {
    return {
      id: 'TEST_3_YOUTUBE_DATA_API_V3',
      name: 'YouTube Data API v3 (1 Quota Unit Smoke Check)',
      passed: false,
      latencyMs: Date.now() - startMs,
      details: {},
      error: 'YOUTUBE_API_KEY / VITE_YOUTUBE_API_KEY is missing in environment (.env.local / .env)',
    };
  }

  const url = `https://www.googleapis.com/youtube/v3/channels?part=id&forHandle=%40TEDEd&key=${encodeURIComponent(ytKey)}`;
  const resp = await fetch(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  const latencyMs = Date.now() - startMs;

  if (resp.status !== 200) {
    const bodyText = redactSecrets((await resp.text()).slice(0, 240));
    throw new Error(`YouTube channels.list returned HTTP ${resp.status}: ${bodyText}`);
  }

  const json = (await resp.json()) as {
    items?: Array<{ id?: string }>;
  };

  if (!Array.isArray(json.items) || json.items.length === 0) {
    throw new Error('YouTube channels.list returned HTTP 200 but items[] was empty');
  }

  return {
    id: 'TEST_3_YOUTUBE_DATA_API_V3',
    name: 'YouTube Data API v3 (1 Quota Unit Smoke Check)',
    passed: true,
    latencyMs,
    details: {
      httpStatus: resp.status,
      handle: '@TEDEd',
      channelId: json.items[0]?.id ?? 'unknown',
      itemCount: json.items.length,
      quotaUnitsUsed: 1,
      configuredKeySlots: configuredKeys.map((k) => k.slot),
    },
  };
}

async function runTest4EndToEndFlow(): Promise<CheckResult> {
  const startMs = Date.now();

  const analysisStart = Date.now();
  const extraction = await defaultAnalysisOrchestrator.analyzePagesSequentially({
    title: 'Binary Search Lecture',
    pages: [{ pageNumber: 1, text: BINARY_SEARCH_PARAGRAPH }],
    targetLanguages: ['en'],
    detectedLanguage: 'en',
  });
  const analysisLatencyMs = Date.now() - analysisStart;

  if (!Array.isArray(extraction.pages) || extraction.pages.length === 0) {
    throw new Error('analyzePagesSequentially returned 0 extracted PageUnits');
  }

  const firstPage = extraction.pages[0]!;
  if (!Array.isArray(firstPage.subTopics) || firstPage.subTopics.length === 0) {
    throw new Error('PageUnit 1 contained 0 extracted SubTopicUnits');
  }

  const subTopic = firstPage.subTopics[0]!;
  const enQueries = subTopic.searchQueries.en ?? [];
  if (enQueries.length === 0) {
    throw new Error(`SubTopicUnit '${subTopic.unitId}' generated 0 English search queries`);
  }

  const memStore = new EduScrollStore(':memory:');
  const ytAdapter = new YouTubeDataApiAdapter(memStore);

  const discoveryStart = Date.now();
  const discovery = await ytAdapter.discoverForSubTopicLanguage({
    subTopic,
    language: 'en',
    maxDurationSeconds: 180,
    maxQueries: 1,
  });
  const discoveryLatencyMs = Date.now() - discoveryStart;

  if (!discovery.providerConfigured) {
    throw new Error('YouTubeDataApiAdapter reported providerConfigured === false');
  }
  if (discovery.candidates.length === 0) {
    throw new Error(
      `YouTubeDataApiAdapter returned 0 verified candidates (retrievalStatus=${discovery.retrievalStatus})`,
    );
  }

  for (const cand of discovery.candidates) {
    const vid = cand.video.externalVideoId;
    if (!YOUTUBE_VIDEO_ID_PATTERN.test(vid)) {
      throw new Error(`Invalid YouTube externalVideoId '${vid}' (expected 11-char ID)`);
    }
  }

  const feedPlan = assembleSequentialFeed({
    pages: [
      {
        ...firstPage,
        subTopics: [subTopic],
      },
    ],
    candidatesByUnitAndLang: {
      [subTopic.unitId]: {
        en: discovery.candidates,
      },
    },
    config: {
      targetLanguages: ['en'],
      maxDurationSeconds: 180,
      minAccuracyThreshold: 80,
    },
    pageDiagnostics: extraction.pageDiagnostics,
    retrievalStatusByUnitAndLang: {
      [subTopic.unitId]: {
        en: discovery.retrievalStatus,
      },
    },
  });

  const firstFeedItem = feedPlan.items[0];
  if (!firstFeedItem) {
    throw new Error('assembleSequentialFeed produced 0 feed items');
  }

  return {
    id: 'TEST_4_REAL_E2E_FLOW',
    name: 'Real End-to-End Flow (Free 3-Agent Engine -> Real 3-Way YouTube Pipeline)',
    passed: true,
    latencyMs: Date.now() - startMs,
    details: {
      analysisLatencyMs,
      discoveryLatencyMs,
      extractedPageCount: extraction.pages.length,
      subTopicUnitId: subTopic.unitId,
      subTopicTitle: subTopic.title,
      generatedEnQueries: enQueries,
      retrievalStatus: discovery.retrievalStatus,
      youtubeQuotaUnitsUsedInMemory: discovery.usedUnits,
      verifiedCandidatesCount: discovery.candidates.length,
      discoveredVideos: discovery.candidates.slice(0, 5).map((c) => ({
        videoId: c.video.externalVideoId,
        title: c.video.title,
        channelTitle: c.video.channelTitle,
        durationSeconds: c.video.durationSeconds,
      })),
      sequentialFeedItemKind: firstFeedItem.kind,
      selectedPrimaryVideo:
        firstFeedItem.kind === 'VIDEO_REEL'
          ? {
              videoId: firstFeedItem.primaryVideo.video.externalVideoId,
              title: firstFeedItem.primaryVideo.video.title,
              relevanceScore: firstFeedItem.primaryVideo.relevanceScore,
            }
          : null,
      geminiDependencyUsed: false,
    },
  };
}

async function runCheckSafely(
  id: string,
  name: string,
  fn: () => Promise<CheckResult>,
): Promise<CheckResult> {
  const startMs = Date.now();
  try {
    return await fn();
  } catch (err) {
    return {
      id,
      name,
      passed: false,
      latencyMs: Date.now() - startMs,
      details: {},
      error: safeErrorMessage(err),
    };
  }
}

async function main(): Promise<void> {
  console.log('======================================================================');
  console.log('EduScroll Live Free-Only AI & 3-Way YouTube Verification Suite');
  console.log('======================================================================');

  const checks: Array<{ id: string; name: string; run: () => Promise<CheckResult> }> = [
    {
      id: 'TEST_1_GROQ_FREE_API',
      name: 'Test 1 — Groq Free API',
      run: runTest1GroqFreeApi,
    },
    {
      id: 'TEST_2_OPENROUTER_FREE_API',
      name: 'Test 2 — OpenRouter Free API',
      run: runTest2OpenRouterFreeApi,
    },
    {
      id: 'TEST_3_YOUTUBE_DATA_API_V3',
      name: 'Test 3 — YouTube Data API v3 (1 Quota Unit)',
      run: runTest3YouTubeApi,
    },
    {
      id: 'TEST_4_REAL_E2E_FLOW',
      name: 'Test 4 — Real End-to-End Flow (3-Agent -> YouTube Pipeline)',
      run: runTest4EndToEndFlow,
    },
  ];

  const results: CheckResult[] = [];

  for (const check of checks) {
    console.log(`\n▶ Running ${check.name}...`);
    const result = await runCheckSafely(check.id, check.name, check.run);
    results.push(result);

    const badge = result.passed ? 'PASS' : 'FAIL';
    console.log(
      redactSecrets(
        `[${badge}] ${result.id} (${result.latencyMs}ms)\n` +
          JSON.stringify(
            result.passed ? result.details : { error: result.error, details: result.details },
            null,
            2,
          ),
      ),
    );
  }

  const passedCount = results.filter((r) => r.passed).length;
  const allPassed = passedCount === results.length;

  console.log('\n======================================================================');
  console.log(
    `SUMMARY: ${passedCount}/${results.length} live verification checks passed (${allPassed ? 'ALL PASS' : 'FAILED'})`,
  );
  for (const r of results) {
    console.log(`  - [${r.passed ? 'PASS' : 'FAIL'}] ${r.id} (${r.latencyMs}ms)${r.error ? ` -> ${redactSecrets(r.error)}` : ''}`);
  }
  console.log('======================================================================');

  if (!allPassed) {
    process.exit(1);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(redactSecrets(`Fatal verification error: ${safeErrorMessage(err)}`));
  process.exit(1);
});
