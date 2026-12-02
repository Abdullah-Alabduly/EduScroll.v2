import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { BatchedRelevanceItemSchema, SourceAnalysisSchema } from '../../shared/contracts.ts';
import type { CanonicalVideo } from '../../shared/contracts.ts';
import {
  AGENT_MODELS,
  AiGatewayError,
  AnalysisOrchestrator,
  CHUNK_HARD_MAX_TOKENS,
  CHUNK_MAX_TARGET_TOKENS,
  CHUNK_MIN_TARGET_TOKENS,
  GROQ_ALLOWED_FREE_MODELS,
  MIN_MATCH_SCORE,
  OPENROUTER_BACKUP_FREE_MODELS,
  OPENROUTER_FREE_MODEL,
  ROUTER_MAX_CONCURRENCY,
  applyQualityGate,
  assertFreeModelForProvider,
  assertGroqFreeModel,
  assertOpenRouterFreeModel,
  chunkDocumentPagesForFreeTier,
  createAiGateway,
  createFreeAiGateway,
  estimateTokens,
  extractJsonString,
  isGroqFreeModelAllowed,
  isOpenRouterFreeModelAllowed,
  normalizeUtf8Text,
  passesQualityGate,
  runQualityGateScorerAgent,
  type AiGatewayClient,
  type GatewayTelemetryEvent,
  type QualityGateEvaluation,
} from './index.ts';

// Silence the gateway's structured telemetry console output during tests.
const originalConsoleLog = console.log;
beforeEach(() => {
  console.log = () => undefined;
});
afterEach(() => {
  console.log = originalConsoleLog;
});

// ---------------------------------------------------------------------------
// Shared fixtures
// ---------------------------------------------------------------------------

function buildSentences(kind: 'en' | 'ar' | 'ru', count: number): string[] {
  const out: string[] = [];
  for (let i = 1; i <= count; i++) {
    if (kind === 'en') {
      out.push(
        `Sentence ${i} explains how binary search halves the sorted array range at every comparison step, giving logarithmic time complexity ${i}.`,
      );
    } else if (kind === 'ar') {
      out.push(
        `الجملة ${i}: يُقَسِّمُ البَحْثُ الثُّنَائِيُّ المَصْفُوفَةَ المُرَتَّبَةَ إِلَى نِصْفَيْنِ فِي كُلِّ مُقَارَنَةٍ وَيُعْطِي تَعْقِيداً لُوغَارِيتْمِيّاً رَقْم ${i}.`,
      );
    } else {
      out.push(
        `Предложение ${i}: двоичный поиск делит отсортированный массив пополам при каждом сравнении и даёт логарифмическую сложность номер ${i}.`,
      );
    }
  }
  return out;
}

function toParagraphs(sentences: string[], perParagraph = 4): string {
  const paragraphs: string[] = [];
  for (let i = 0; i < sentences.length; i += perParagraph) {
    paragraphs.push(sentences.slice(i, i + perParagraph).join(' '));
  }
  return paragraphs.join('\n\n');
}

interface MockCall {
  url: string;
  model: string;
  authorization: string;
  body: { model: string; messages: Array<{ role: string; content: string }>; max_tokens: number };
}

function jsonResponse(content: string, status = 200, headers: Record<string, string> = {}): Response {
  if (status !== 200) {
    return new Response(JSON.stringify({ error: { message: `HTTP ${status}` } }), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    });
  }
  return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function makeFetch(
  handler: (call: MockCall, index: number) => Response | Promise<Response>,
): { fetchImpl: typeof fetch; calls: MockCall[] } {
  const calls: MockCall[] = [];
  const fetchImpl = (async (input: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as MockCall['body'];
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const call: MockCall = {
      url: String(input),
      model: body.model,
      authorization: headers.Authorization ?? '',
      body,
    };
    calls.push(call);
    return handler(call, calls.length - 1);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const GOOD_JSON = JSON.stringify({ ok: true, value: 42 });
const TEST_ENV = { GROQ_API_KEY: 'test-groq-key', OPENROUTER_API_KEY: 'test-openrouter-key' };

// ---------------------------------------------------------------------------
// (a) Chunker
// ---------------------------------------------------------------------------

describe('Chunker: UTF-8 safe free-tier chunking', () => {
  for (const kind of ['en', 'ar', 'ru'] as const) {
    test(`${kind}: 10,000+ token document splits into safe bounded chunks with ~150-token overlap`, () => {
      const sentences = buildSentences(kind, kind === 'en' ? 520 : 460);
      const text = toParagraphs(sentences);
      assert.ok(estimateTokens(text) >= 10_000, `fixture must exceed 10k tokens (got ${estimateTokens(text)})`);

      const result = chunkDocumentPagesForFreeTier([{ pageNumber: 1, text }]);
      assert.ok(result.chunks.length >= 3, 'long document must produce multiple chunks');

      for (const [i, chunk] of result.chunks.entries()) {
        assert.equal(chunk.chunkIndex, i);
        assert.equal(chunk.totalChunks, result.chunks.length);
        assert.ok(chunk.estimatedTokens < CHUNK_HARD_MAX_TOKENS, `chunk ${i} has ${chunk.estimatedTokens} tokens`);
        assert.ok(estimateTokens(chunk.text) < CHUNK_HARD_MAX_TOKENS);
        assert.ok(!chunk.text.includes('\uFFFD'), 'no UTF-8 replacement characters');
        assert.equal(chunk.text, normalizeUtf8Text(chunk.text), 'chunk text is NFC-normalized UTF-8');
        if (i < result.chunks.length - 1) {
          assert.ok(
            chunk.estimatedTokens >= CHUNK_MIN_TARGET_TOKENS - 200 &&
              chunk.estimatedTokens <= CHUNK_MAX_TARGET_TOKENS + 50,
            `full chunk ${i} should be ~2,500-3,200 tokens (got ${chunk.estimatedTokens})`,
          );
        }
        if (i > 0) {
          assert.ok(
            chunk.overlapTokens >= 100 && chunk.overlapTokens <= 220,
            `chunk ${i} overlap should be ~150 tokens (got ${chunk.overlapTokens})`,
          );
          // The overlap prefix must literally be the tail of the previous chunk (no corruption).
          const probe = chunk.text.replace(/^\[\[PAGE \d+\]\]\s*/, '').slice(0, 40);
          assert.ok(
            result.chunks[i - 1]!.text.includes(probe),
            `chunk ${i} must begin with text carried from chunk ${i - 1}`,
          );
        }
      }

      // Zero corruption / reversal: every source sentence survives intact in some chunk, in order.
      let cursor = 0;
      for (const sentence of sentences) {
        const normalized = normalizeUtf8Text(sentence);
        const idx = result.chunks.findIndex((c, ci) => ci >= cursor && c.text.includes(normalized));
        assert.notEqual(idx, -1, `sentence missing or corrupted: ${normalized.slice(0, 40)}`);
        cursor = Math.max(cursor, idx);
      }
    });
  }

  test('multi-page documents keep every page (no 12-page / 2,600-char truncation) and flag EMPTY pages', () => {
    const pages = Array.from({ length: 30 }, (_, i) => ({
      pageNumber: i + 1,
      text: i === 4 ? '   ' : `Page ${i + 1}: ${'Photosynthesis converts light energy into chemical energy. '.repeat(120)}`,
    }));
    const result = chunkDocumentPagesForFreeTier(pages);
    const covered = new Set(result.chunks.flatMap((c) => c.pageNumbers));
    for (let p = 1; p <= 30; p++) {
      if (p === 5) assert.ok(!covered.has(p));
      else assert.ok(covered.has(p), `page ${p} must be covered`);
    }
    assert.deepEqual(
      result.pageDiagnostics.map((d) => [d.pageNumber, d.status]),
      [[5, 'EMPTY']],
    );
    // No truncation: the 2,600+ char pages are preserved in full.
    const joined = result.chunks.map((c) => c.text).join('\n');
    assert.ok(joined.includes('Page 30:'));
    assert.ok(joined.length > 30 * 3_000);
  });
});

// ---------------------------------------------------------------------------
// (b) Gateway failover
// ---------------------------------------------------------------------------

describe('Gateway: Groq -> openrouter/free failover', () => {
  const baseRequest = {
    agent: 'documentAnalyzer' as const,
    primaryModel: AGENT_MODELS.documentAnalyzer,
    messages: [
      { role: 'system' as const, content: 'Return JSON.' },
      { role: 'user' as const, content: 'Analyze this small chunk.' },
    ],
    maxOutputTokens: 500,
  };

  test('happy path uses Groq primary model with no fallback', async () => {
    const { fetchImpl, calls } = makeFetch(() => jsonResponse(GOOD_JSON));
    const events: GatewayTelemetryEvent[] = [];
    const gateway = createAiGateway({ env: TEST_ENV, fetchImpl, onTelemetry: (e) => events.push(e) });
    const res = await gateway.completeJson<{ ok: boolean }>(baseRequest);
    assert.equal(res.data.ok, true);
    assert.equal(calls.length, 1);
    assert.match(calls[0]!.url, /api\.groq\.com/);
    assert.equal(calls[0]!.model, AGENT_MODELS.documentAnalyzer);
    assert.equal(events[0]!.provider, 'groq');
    assert.equal(events[0]!.fallbackUsed, false);
  });

  test('Groq 429 + retry-after sleeps for the header value then fails over to openrouter/free', async () => {
    const { fetchImpl, calls } = makeFetch((call) =>
      call.url.includes('groq.com') ? jsonResponse('', 429, { 'retry-after': '2' }) : jsonResponse(GOOD_JSON),
    );
    const sleeps: number[] = [];
    const events: GatewayTelemetryEvent[] = [];
    const gateway = createAiGateway({
      env: TEST_ENV,
      fetchImpl,
      sleepImpl: async (ms) => {
        sleeps.push(ms);
      },
      onTelemetry: (e) => events.push(e),
    });

    const res = await gateway.completeJson<{ ok: boolean }>(baseRequest);
    assert.equal(res.data.ok, true);
    assert.deepEqual(sleeps, [2000], 'retry-after: 2 must be respected via sleepImpl');
    assert.deepEqual(
      calls.map((c) => c.model),
      [AGENT_MODELS.documentAnalyzer, OPENROUTER_FREE_MODEL],
    );
    assert.equal(events.length, 1);
    assert.equal(events[0]!.agent, 'documentAnalyzer');
    assert.equal(events[0]!.provider, 'openrouter');
    assert.equal(events[0]!.model, 'openrouter/free');
    assert.equal(events[0]!.fallbackUsed, true);
    assert.equal(events[0]!.fallbackReason, 'HTTP_429');
    assert.equal(typeof events[0]!.estimatedTokens, 'number');
    assert.ok(events[0]!.estimatedTokens > 0);
    assert.equal(typeof events[0]!.latencyMs, 'number');
  });

  test('oversized payload (> 5,500 estimated tokens) skips Groq and goes straight to openrouter/free', async () => {
    const { fetchImpl, calls } = makeFetch(() => jsonResponse(GOOD_JSON));
    const events: GatewayTelemetryEvent[] = [];
    const gateway = createAiGateway({ env: TEST_ENV, fetchImpl, onTelemetry: (e) => events.push(e) });
    const hugeUser = 'word '.repeat(5_200); // ~6,500 tokens of ASCII
    await gateway.completeJson({
      ...baseRequest,
      messages: [
        { role: 'system', content: 'Return JSON.' },
        { role: 'user', content: hugeUser },
      ],
    });
    assert.equal(calls.length, 1);
    assert.match(calls[0]!.url, /openrouter\.ai/);
    assert.equal(calls[0]!.model, 'openrouter/free');
    assert.deepEqual(
      { ...events[0]!, latencyMs: 0, estimatedTokens: 0 },
      {
        stage: 'DOCUMENT_ANALYSIS',
        agent: 'documentAnalyzer',
        provider: 'openrouter',
        model: 'openrouter/free',
        fallbackUsed: true,
        estimatedTokens: 0,
        latencyMs: 0,
        fallbackReason: 'TOKEN_LIMIT_GUARD',
      },
    );
    assert.ok(events[0]!.estimatedTokens > 5_000);
  });

  test('Groq 413 falls over to openrouter/free', async () => {
    const { fetchImpl } = makeFetch((call) =>
      call.url.includes('groq.com') ? jsonResponse('', 413) : jsonResponse(GOOD_JSON),
    );
    const events: GatewayTelemetryEvent[] = [];
    const gateway = createAiGateway({ env: TEST_ENV, fetchImpl, onTelemetry: (e) => events.push(e) });
    await gateway.completeJson(baseRequest);
    assert.equal(events[0]!.provider, 'openrouter');
    assert.equal(events[0]!.fallbackUsed, true);
    assert.equal(events[0]!.fallbackReason, 'HTTP_413');
  });

  test('missing Groq key routes to openrouter/free; missing both keys fails clearly', async () => {
    const { fetchImpl, calls } = makeFetch(() => jsonResponse(GOOD_JSON));
    const events: GatewayTelemetryEvent[] = [];
    const gateway = createAiGateway({
      env: { OPENROUTER_API_KEY: 'test-openrouter-key' },
      fetchImpl,
      onTelemetry: (e) => events.push(e),
    });
    assert.deepEqual(gateway.isConfigured(), { groq: false, openrouter: true, any: true });
    await gateway.completeJson(baseRequest);
    assert.equal(calls.length, 1);
    assert.match(calls[0]!.url, /openrouter\.ai/);
    assert.equal(events[0]!.fallbackReason, 'GROQ_KEY_MISSING');

    const none = createAiGateway({ env: { GROQ_API_KEY: 'MY_GROQ_API_KEY', OPENROUTER_API_KEY: '' }, fetchImpl });
    assert.equal(none.isConfigured().any, false, 'placeholders are rejected');
    await assert.rejects(
      () => none.completeJson(baseRequest),
      (err: Error) => err.name === 'AiAnalysisError' && err.message.startsWith('AI_ANALYSIS_FAILED'),
    );
  });

  test('429 on both providers surfaces AiQuotaError / AI_QUOTA_EXCEEDED', async () => {
    const { fetchImpl } = makeFetch(() => jsonResponse('', 429, { 'retry-after': '1' }));
    const gateway = createAiGateway({ env: TEST_ENV, fetchImpl, sleepImpl: async () => undefined });
    await assert.rejects(
      () => gateway.completeJson(baseRequest),
      (err: Error) => err.name === 'AiQuotaError' && err.message === 'AI_QUOTA_EXCEEDED',
    );
  });

  test('OpenRouter backup :free chain automatically fails over from openrouter/free on 429 to nvidia/nemotron-3.5-lightning:free', async () => {
    const { fetchImpl, calls } = makeFetch((call) => {
      if (call.model === 'openrouter/free') {
        return jsonResponse('', 429);
      }
      return jsonResponse(GOOD_JSON);
    });
    const events: GatewayTelemetryEvent[] = [];
    const gateway = createFreeAiGateway({
      env: { GROQ_API_KEY: '', OPENROUTER_API_KEY: 'test-openrouter-key' },
      fetchImpl,
      onTelemetry: (e) => events.push(e),
    });

    const res = await gateway.completeJson<{ ok: boolean; value: number }>(baseRequest);
    assert.deepEqual(res.data, { ok: true, value: 42 });
    assert.deepEqual(
      calls.map((c) => c.model),
      ['openrouter/free', 'nvidia/nemotron-3.5-lightning:free'],
    );
    assert.equal(events.length, 1);
    assert.equal(events[0]!.stage, 'DOCUMENT_ANALYSIS');
    assert.equal(events[0]!.provider, 'openrouter');
    assert.equal(events[0]!.model, 'nvidia/nemotron-3.5-lightning:free');
    assert.equal(events[0]!.fallbackUsed, true);
    assert.equal(events[0]!.fallbackReason, 'GROQ_KEY_MISSING');
  });

  test('Groq 429 + openrouter/free 429 cascades cleanly to nvidia/nemotron-3.5-lightning:free', async () => {
    const { fetchImpl, calls } = makeFetch((call) => {
      if (call.url.includes('groq.com')) return jsonResponse('', 429);
      if (call.model === 'openrouter/free') return jsonResponse('', 429);
      return jsonResponse(GOOD_JSON);
    });
    const events: GatewayTelemetryEvent[] = [];
    const gateway = createFreeAiGateway({
      env: TEST_ENV,
      fetchImpl,
      sleepImpl: async () => undefined,
      onTelemetry: (e) => events.push(e),
    });

    const res = await gateway.completeJson<{ ok: boolean }>(baseRequest);
    assert.equal(res.data.ok, true);
    assert.deepEqual(
      calls.map((c) => c.model),
      [AGENT_MODELS.documentAnalyzer, 'openrouter/free', 'nvidia/nemotron-3.5-lightning:free'],
    );
    assert.equal(events[0]!.provider, 'openrouter');
    assert.equal(events[0]!.model, 'nvidia/nemotron-3.5-lightning:free');
    assert.equal(events[0]!.fallbackReason, 'HTTP_429');
  });
});

// ---------------------------------------------------------------------------
// (b2) Free-Only Runtime Guard
// ---------------------------------------------------------------------------

describe('Gateway: Free-Only Runtime Guard (AI_NON_FREE_MODEL_BLOCKED)', () => {
  const paidOpenRouterModels = [
    'openai/gpt-4o',
    'anthropic/claude-3.5-sonnet',
    'openrouter/auto',
    ':free',
  ] as const;

  const nonWhitelistedGroqModels = [
    'llama-3.3-70b-versatile',
    'mixtral-8x7b-32768',
  ] as const;

  test('blocks paid OpenRouter models synchronously and before any network request', async () => {
    const { fetchImpl, calls } = makeFetch(() => jsonResponse(GOOD_JSON));
    const gateway = createFreeAiGateway({ env: TEST_ENV, fetchImpl });

    for (const paidModel of paidOpenRouterModels) {
      assert.equal(isOpenRouterFreeModelAllowed(paidModel), false, `${paidModel} must not be allowed`);
      assert.throws(
        () => assertOpenRouterFreeModel(paidModel),
        (err: unknown) =>
          err instanceof AiGatewayError &&
          err.code === 'AI_NON_FREE_MODEL_BLOCKED' &&
          err.provider === 'openrouter',
      );
      assert.throws(
        () => assertFreeModelForProvider('openrouter', paidModel),
        (err: unknown) => err instanceof AiGatewayError && err.code === 'AI_NON_FREE_MODEL_BLOCKED',
      );

      await assert.rejects(
        () =>
          gateway.completeJson({
            agent: 'documentAnalyzer',
            primaryModel: AGENT_MODELS.documentAnalyzer,
            openRouterModel: paidModel,
            messages: [{ role: 'user', content: 'Return JSON.' }],
          }),
        (err: unknown) =>
          err instanceof AiGatewayError &&
          err.code === 'AI_NON_FREE_MODEL_BLOCKED' &&
          err.provider === 'openrouter',
      );

      const badBackupGateway = createFreeAiGateway({
        env: TEST_ENV,
        fetchImpl,
        openRouterBackupModels: [paidModel],
      });
      await assert.rejects(
        () =>
          badBackupGateway.completeJson({
            agent: 'documentAnalyzer',
            primaryModel: AGENT_MODELS.documentAnalyzer,
            messages: [{ role: 'user', content: 'Return JSON.' }],
          }),
        (err: unknown) => err instanceof AiGatewayError && err.code === 'AI_NON_FREE_MODEL_BLOCKED',
      );
    }

    assert.equal(calls.length, 0, 'zero network calls must occur when a non-free OpenRouter model is blocked');
  });

  test('blocks non-whitelisted Groq models synchronously and before any network request', async () => {
    const { fetchImpl, calls } = makeFetch(() => jsonResponse(GOOD_JSON));
    const gateway = createFreeAiGateway({ env: TEST_ENV, fetchImpl });

    for (const blockedGroqModel of nonWhitelistedGroqModels) {
      assert.equal(isGroqFreeModelAllowed(blockedGroqModel), false, `${blockedGroqModel} must not be allowed`);
      assert.throws(
        () => assertGroqFreeModel(blockedGroqModel),
        (err: unknown) =>
          err instanceof AiGatewayError &&
          err.code === 'AI_NON_FREE_MODEL_BLOCKED' &&
          err.provider === 'groq',
      );
      assert.throws(
        () => assertFreeModelForProvider('groq', blockedGroqModel),
        (err: unknown) => err instanceof AiGatewayError && err.code === 'AI_NON_FREE_MODEL_BLOCKED',
      );

      await assert.rejects(
        () =>
          gateway.completeJson({
            agent: 'documentAnalyzer',
            primaryModel: blockedGroqModel,
            messages: [{ role: 'user', content: 'Return JSON.' }],
          }),
        (err: unknown) =>
          err instanceof AiGatewayError &&
          err.code === 'AI_NON_FREE_MODEL_BLOCKED' &&
          err.provider === 'groq',
      );
    }

    assert.equal(calls.length, 0, 'zero network calls must occur when a non-whitelisted Groq model is blocked');
  });

  test('permits exact locked Groq free whitelist and OpenRouter free models', () => {
    for (const allowedGroq of GROQ_ALLOWED_FREE_MODELS) {
      assert.equal(isGroqFreeModelAllowed(allowedGroq), true);
      assert.equal(assertGroqFreeModel(allowedGroq), allowedGroq);
    }
    assert.equal(isOpenRouterFreeModelAllowed(OPENROUTER_FREE_MODEL), true);
    for (const backupFree of OPENROUTER_BACKUP_FREE_MODELS) {
      assert.equal(isOpenRouterFreeModelAllowed(backupFree), true);
      assert.equal(assertOpenRouterFreeModel(backupFree), backupFree);
    }
  });
});

// ---------------------------------------------------------------------------
// (c) JSON repair, <think> stripping, and response_format fallback
// ---------------------------------------------------------------------------

describe('Gateway: automatic JSON repair retry', () => {
  const request = {
    agent: 'searchQueryRouter' as const,
    primaryModel: AGENT_MODELS.searchQueryRouter,
    messages: [{ role: 'user' as const, content: 'Give me JSON.' }],
    maxOutputTokens: 300,
  };

  test('malformed first response triggers exactly one repair retry (repairUsed: true)', async () => {
    const { fetchImpl, calls } = makeFetch((_call, index) =>
      index === 0 ? jsonResponse('{"ok": true, "value": ') : jsonResponse('```json\n' + GOOD_JSON + '\n```'),
    );
    const events: GatewayTelemetryEvent[] = [];
    const gateway = createAiGateway({ env: TEST_ENV, fetchImpl, onTelemetry: (e) => events.push(e) });
    const res = await gateway.completeJson<{ ok: boolean; value: number }>(request);
    assert.deepEqual(res.data, { ok: true, value: 42 });
    assert.equal(calls.length, 2);
    assert.equal(events[0]!.repairUsed, true);
    const repairPrompt = calls[1]!.body.messages.at(-1)!;
    assert.equal(repairPrompt.role, 'user');
    assert.match(repairPrompt.content, /failed parsing or schema validation/);
  });

  test('fenced JSON and <think>...</think> blocks parse cleanly without needing repair', async () => {
    assert.equal(
      extractJsonString('<think>\n{"draft":1}\n</think>\n```json\n{"ok":true,"value":42}\n```'),
      '{"ok":true,"value":42}',
    );
    const { fetchImpl, calls } = makeFetch(() =>
      jsonResponse('<think>Reasoning trace with {brace}</think>\nHere you go:\n```json\n' + GOOD_JSON + '\n```'),
    );
    const events: GatewayTelemetryEvent[] = [];
    const gateway = createAiGateway({ env: TEST_ENV, fetchImpl, onTelemetry: (e) => events.push(e) });
    const res = await gateway.completeJson<{ value: number }>(request);
    assert.equal(res.data.value, 42);
    assert.equal(calls.length, 1);
    assert.equal(events[0]!.repairUsed, undefined);
  });

  test('HTTP 400 response_format rejection automatically retries without response_format on same model', async () => {
    const { fetchImpl, calls } = makeFetch((_call, idx) => {
      if (idx === 0) {
        return new Response(
          JSON.stringify({ error: { message: 'response_format json_object is an unsupported parameter' } }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        );
      }
      return jsonResponse(GOOD_JSON);
    });
    const gateway = createFreeAiGateway({ env: { GROQ_API_KEY: 'test-groq-key' }, fetchImpl });
    const res = await gateway.completeJson<{ ok: boolean; value: number }>(request);
    assert.deepEqual(res.data, { ok: true, value: 42 });
    assert.equal(calls.length, 2);
  });

  test('schema-validator failure repairs once, then a second failure throws AiAnalysisError', async () => {
    const validate = (parsed: unknown): { ok: boolean } => {
      if (!(parsed as { ok?: boolean }).ok) throw new Error('ok must be true');
      return parsed as { ok: boolean };
    };
    const repairable = makeFetch((_c, i) => jsonResponse(i === 0 ? '{"ok":false}' : GOOD_JSON));
    const g1 = createAiGateway({ env: TEST_ENV, fetchImpl: repairable.fetchImpl });
    assert.equal((await g1.completeJson({ ...request, validate })).data.ok, true);
    assert.equal(repairable.calls.length, 2);

    const hopeless = makeFetch(() => jsonResponse('{"ok":false}'));
    const g2 = createAiGateway({ env: TEST_ENV, fetchImpl: hopeless.fetchImpl });
    await assert.rejects(
      () => g2.completeJson({ ...request, validate }),
      (err: Error) => err.name === 'AiAnalysisError' && /AI_JSON_PARSE_FAILED/.test(err.message),
    );
    assert.equal(hopeless.calls.length, 2, 'exactly one repair retry, never more');
  });
});

// ---------------------------------------------------------------------------
// (d) Quality gate
// ---------------------------------------------------------------------------

describe('Quality Gate Scorer: MIN_MATCH_SCORE = 80', () => {
  test('threshold constant is 80', () => {
    assert.equal(MIN_MATCH_SCORE, 80);
  });

  test('passesQualityGate rejects < 80 and accepts >= 80', () => {
    for (const s of [0, 65, 79, 79.9]) assert.equal(passesQualityGate(s), false, `score ${s}`);
    for (const s of [80, 88, 100]) assert.equal(passesQualityGate(s), true, `score ${s}`);
    assert.equal(passesQualityGate(Number.NaN), false);
  });

  test('applyQualityGate partitions strictly and recomputes `passed` (ignores model-claimed passed)', () => {
    const ev = (videoId: string, score: number, passed = true): QualityGateEvaluation => ({
      videoId,
      score,
      passed,
      matchedConcept: 'Binary Search',
      educationalSignal: 0.9,
      reasonShort: 'reason text',
    });
    const out = applyQualityGate([ev('v0', 0), ev('v65', 65), ev('v79', 79), ev('v80', 80, false), ev('v88', 88), ev('v100', 100)]);
    assert.deepEqual(out.accepted.map((e) => e.videoId), ['v80', 'v88', 'v100']);
    assert.deepEqual(out.rejected.map((e) => e.videoId), ['v0', 'v65', 'v79']);
    assert.ok(out.accepted.every((e) => e.passed && e.score >= 80));
    assert.ok(out.rejected.every((e) => !e.passed && e.score < 80));
  });

  test('runQualityGateScorerAgent gates real agent output and rejects skipped candidates', async () => {
    const scores: Record<string, number> = { vid_0: 0, vid_65: 65, vid_79: 79, vid_80: 80, vid_88: 88, vid_100: 100 };
    const { fetchImpl, calls } = makeFetch(() =>
      jsonResponse(
        JSON.stringify({
          evaluations: Object.entries(scores).map(([videoId, score]) => ({
            videoId,
            score,
            educationalSignal: 0.8,
            matchedConcept: 'Binary Search',
            reasonShort: 'because',
          })),
        }),
      ),
    );
    const gateway = createAiGateway({ env: TEST_ENV, fetchImpl });
    const candidates = [...Object.keys(scores), 'vid_skipped'].map((videoId) => ({
      videoId,
      title: `Title ${videoId}`,
      description: 'desc',
      channelTitle: 'Channel',
      durationSeconds: 120,
    }));
    const out = await runQualityGateScorerAgent(
      { concept: { title: 'Binary Search', summary: 'Halves the search space.' }, candidates },
      gateway,
    );
    assert.equal(calls[0]!.model, AGENT_MODELS.qualityGateScorer);
    assert.deepEqual(out.accepted.map((e) => e.videoId), ['vid_80', 'vid_88', 'vid_100']);
    assert.deepEqual(out.rejected.map((e) => e.videoId).sort(), ['vid_0', 'vid_65', 'vid_79', 'vid_skipped']);
  });

  test('orchestrator.scoreCandidateRelevance returns only accepted (>= 80) items as valid BatchedRelevanceItem', async () => {
    const { fetchImpl } = makeFetch(() =>
      jsonResponse(
        JSON.stringify({
          evaluations: [
            { videoId: 'ytAAA111', score: 88, educationalSignal: 0.9, matchedConcept: 'Binary Search', reasonShort: 'Great explainer' },
            { videoId: 'ytBBB222', score: 79, educationalSignal: 0.9, matchedConcept: 'Binary Search', reasonShort: 'Almost there' },
            { videoId: 'ytCCC333', score: 100, educationalSignal: 1, matchedConcept: 'Binary Search', reasonShort: 'Perfect match' },
          ],
        }),
      ),
    );
    const orchestrator = new AnalysisOrchestrator({ gateway: createAiGateway({ env: TEST_ENV, fetchImpl }) });
    const analysis = SourceAnalysisSchema.parse({
      summary: 'A study guide about binary search and logarithmic time complexity of sorted arrays.',
      topic: 'Binary Search',
      subtopics: ['Binary Search'],
      concepts: ['Binary Search', 'Time Complexity'],
      keywords: ['binary search', 'algorithm', 'complexity'],
      learningObjectives: ['Understand binary search', 'Analyze time complexity'],
      difficulty: 'BEGINNER',
      language: 'en',
      searchQueries: [
        { query: 'binary search explained', language: 'en', conceptTarget: 'Binary Search' },
        { query: 'binary search in 100 seconds', language: 'en', conceptTarget: 'Binary Search' },
      ],
    });
    const mkVideo = (id: string): CanonicalVideo => ({
      id: `yt_${id}`,
      provider: 'YOUTUBE',
      externalVideoId: id,
      title: `Video ${id}`,
      description: 'About binary search',
      channelId: 'chan1',
      channelTitle: 'Channel',
      thumbnailUrl: 'https://example.com/t.jpg',
      durationSeconds: 150,
      language: 'en',
    } as CanonicalVideo);

    const map = await orchestrator.scoreCandidateRelevance({
      analysis,
      candidates: [mkVideo('ytAAA111'), mkVideo('ytBBB222'), mkVideo('ytCCC333')],
    });
    assert.deepEqual([...map.keys()].sort(), ['ytAAA111', 'ytCCC333']);
    assert.equal(map.get('ytAAA111')!.relevanceScore, 0.88);
    assert.equal(map.get('ytCCC333')!.relevanceScore, 1);
    for (const item of map.values()) BatchedRelevanceItemSchema.parse(item);
  });

  test('scoreCandidateRelevance degrades to an empty Map when unconfigured, empty, or failing (DEC-042)', async () => {
    const analysis = SourceAnalysisSchema.parse({
      summary: 'A study guide about binary search and logarithmic time complexity of sorted arrays.',
      topic: 'Binary Search',
      subtopics: ['Binary Search'],
      concepts: ['Binary Search', 'Time Complexity'],
      keywords: ['binary search', 'algorithm', 'complexity'],
      learningObjectives: ['Understand binary search', 'Analyze time complexity'],
      difficulty: 'BEGINNER',
      language: 'en',
      searchQueries: [
        { query: 'binary search explained', language: 'en', conceptTarget: 'Binary Search' },
        { query: 'binary search in 100 seconds', language: 'en', conceptTarget: 'Binary Search' },
      ],
    });
    const video = {
      id: 'yt_x', provider: 'YOUTUBE', externalVideoId: 'ytXXX111', title: 'T', description: 'D',
      channelId: 'c', channelTitle: 'C', thumbnailUrl: '', durationSeconds: 100, language: 'en',
    } as CanonicalVideo;

    const unconfigured = new AnalysisOrchestrator({ gateway: createAiGateway({ env: {} }) });
    assert.equal((await unconfigured.scoreCandidateRelevance({ analysis, candidates: [video] })).size, 0);

    const configured = new AnalysisOrchestrator({
      gateway: createAiGateway({ env: TEST_ENV, fetchImpl: makeFetch(() => jsonResponse('', 500)).fetchImpl }),
    });
    assert.equal((await configured.scoreCandidateRelevance({ analysis, candidates: [] })).size, 0);
    assert.equal((await configured.scoreCandidateRelevance({ analysis, candidates: [video] })).size, 0);
  });
});

// ---------------------------------------------------------------------------
// (e) End-to-end orchestrator & concurrency
// ---------------------------------------------------------------------------

interface E2EStats {
  analyzerCalls: number;
  routerCalls: number;
  maxRouterInFlight: number;
}

/** Deterministic fake Groq: Document Analyzer emits one concept per [[PAGE n]] marker; Router emits queries. */
function makeE2EFetch(options: { failAnalyzerChunk?: number } = {}): { fetchImpl: typeof fetch; stats: E2EStats } {
  const stats: E2EStats = { analyzerCalls: 0, routerCalls: 0, maxRouterInFlight: 0 };
  let routerInFlight = 0;

  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as MockCall['body'];
    const user = body.messages.find((m) => m.role === 'user')?.content ?? '';

    if (body.model === AGENT_MODELS.documentAnalyzer) {
      const callIndex = stats.analyzerCalls++;
      if (options.failAnalyzerChunk === callIndex) {
        return jsonResponse('', 400);
      }
      const markers = [...user.matchAll(/\[\[PAGE (\d+)\]\]/g)].map((m) => Number(m[1]));
      const pages = [...new Set(markers.length > 0 ? markers : [1])].sort((a, b) => a - b);
      return jsonResponse(
        JSON.stringify({
          language: 'en',
          script: 'en',
          educationalCategory: 'Computer Science',
          difficulty: 'INTERMEDIATE',
          summary: 'This chunk teaches search algorithms and complexity.',
          concepts: pages
            .filter((p) => p % 7 !== 0) // every 7th page yields no teachable concept
            .map((p) => ({
              pageNumber: p,
              title: `Concept Topic ${p}`,
              summary: `Page ${p} explains algorithm number ${p} with distinct unique reasoning ${p * 31}.`,
              keyTerms: [`term${p}a`, `term${p}b`],
              keyTermsEnglish: [`algorithm ${p}`, `complexity ${p}`],
              mainTopic: `Main Topic ${Math.ceil(p / 3)}`,
            })),
        }),
      );
    }

    if (body.model === AGENT_MODELS.searchQueryRouter) {
      stats.routerCalls++;
      routerInFlight++;
      stats.maxRouterInFlight = Math.max(stats.maxRouterInFlight, routerInFlight);
      await new Promise((resolve) => setTimeout(resolve, 15));
      routerInFlight--;
      const title = /Concept title: (.+)/.exec(user)?.[1] ?? 'topic';
      return jsonResponse(
        JSON.stringify({
          keywordsPrimary: [`${title} key`, `${title} term`],
          keywordsEnglish: [`${title} algorithm`, `${title} complexity`],
          searchQueries: {
            en: [`${title} explained simply`, `${title} in 100 seconds`],
            ar: [`${title} شرح قصير`, `${title} ببساطة`],
          },
        }),
      );
    }

    return jsonResponse('', 500);
  }) as typeof fetch;

  return { fetchImpl, stats };
}

function makeE2EPages(pageCount: number): Array<{ pageNumber: number; text: string }> {
  return Array.from({ length: pageCount }, (_, i) => ({
    pageNumber: i + 1,
    text:
      i === 2
        ? '' // blank page -> EMPTY diagnostic
        : `Page ${i + 1} overview. ${'Algorithms analyze data step by step and measure time complexity carefully. '.repeat(40)}`,
  }));
}

describe('AnalysisOrchestrator: chunker -> Document Analyzer -> Search Query Router', () => {
  test('analyzePagesSequentially returns the exact 3-Way pipeline contract with full diagnostics', async () => {
    const { fetchImpl, stats } = makeE2EFetch();
    const gateway = createAiGateway({ env: { GROQ_API_KEY: 'test-groq-key' }, fetchImpl });
    const orchestrator = new AnalysisOrchestrator({ gateway });
    const inputPages = makeE2EPages(14);

    const out = await orchestrator.analyzePagesSequentially({
      title: 'Algorithms 101',
      pages: inputPages,
      targetLanguages: ['en', 'ar'],
      detectedLanguage: 'en',
      observability: { jobId: 'job1', documentId: 'doc1' },
    });

    assert.equal(typeof out.summary, 'string');
    assert.ok(out.summary.length > 0);
    assert.equal(out.difficulty, 'INTERMEDIATE');
    assert.ok(stats.analyzerCalls >= 1);

    // Concurrency bound
    assert.ok(stats.routerCalls >= 8);
    assert.ok(stats.maxRouterInFlight <= ROUTER_MAX_CONCURRENCY, `max in-flight ${stats.maxRouterInFlight}`);
    assert.ok(stats.maxRouterInFlight >= 2, 'router should actually run concurrently');

    // PageUnit[] / SubTopicUnit[] contract
    assert.ok(out.pages.length > 0);
    let lastPage = 0;
    for (const page of out.pages) {
      assert.ok(page.pageNumber > lastPage, 'pages sorted ascending');
      lastPage = page.pageNumber;
      assert.ok(Array.isArray(page.mainTopics));
      assert.ok(page.subTopics.length > 0);
      page.subTopics.forEach((unit, i) => {
        assert.equal(unit.pageNumber, page.pageNumber);
        assert.equal(unit.orderIndex, i + 1);
        assert.equal(unit.unitId, `p${page.pageNumber}_u${unit.orderIndex}`);
        assert.ok(unit.title.length >= 3);
        assert.ok(unit.conceptSummary.length > 0);
        assert.ok(unit.keywordsPrimary.length > 0);
        assert.ok(unit.keywordsEnglish.length > 0);
        assert.ok((unit.searchQueries.en?.length ?? 0) > 0, 'en queries present');
        assert.ok((unit.searchQueries.ar?.length ?? 0) > 0, 'ar queries present');
      });
    }

    // Diagnostics cover every input page exactly once
    assert.deepEqual(
      out.pageDiagnostics.map((d) => d.pageNumber),
      inputPages.map((p) => p.pageNumber),
    );
    const byPage = new Map(out.pageDiagnostics.map((d) => [d.pageNumber, d]));
    assert.equal(byPage.get(3)!.status, 'EMPTY');
    assert.equal(byPage.get(7)!.status, 'NO_EDUCATIONAL_CONTENT');
    assert.equal(byPage.get(14)!.status, 'NO_EDUCATIONAL_CONTENT');
    for (const page of out.pages) {
      const diag = byPage.get(page.pageNumber)!;
      assert.equal(diag.status, 'EXTRACTED');
      assert.equal(diag.subTopicCount, page.subTopics.length);
    }
  });

  test('a failed chunk marks its pages EXTRACTION_FAILED while other chunks still succeed', async () => {
    const { fetchImpl } = makeE2EFetch({ failAnalyzerChunk: 0 });
    const gateway = createAiGateway({ env: { GROQ_API_KEY: 'test-groq-key' }, fetchImpl });
    const orchestrator = new AnalysisOrchestrator({ gateway });
    // Default bounds: chunk 0 covers pages 1-4 (pages 1-2 only live in chunk 0), chunk 1 covers 4-8, ...
    const out = await orchestrator.analyzePagesSequentially({
      title: 'Algorithms 101',
      pages: makeE2EPages(12).filter((p) => p.pageNumber !== 3),
      targetLanguages: ['en'],
      detectedLanguage: 'en',
    });
    const byPage = new Map(out.pageDiagnostics.map((d) => [d.pageNumber, d]));
    assert.equal(byPage.get(1)!.status, 'EXTRACTION_FAILED');
    assert.equal(byPage.get(2)!.status, 'EXTRACTION_FAILED');
    assert.equal(byPage.get(10)!.status, 'EXTRACTED', 'later chunks still extract');
    assert.deepEqual(
      out.pageDiagnostics.map((d) => d.pageNumber),
      Array.from({ length: 12 }, (_, i) => i + 1).filter((n) => n !== 3),
    );
  });

  test('empty pages throw AiAnalysisError("AI_ANALYSIS_FAILED: empty_pages")', async () => {
    const orchestrator = new AnalysisOrchestrator({ gateway: createAiGateway({ env: TEST_ENV }) });
    await assert.rejects(
      () =>
        orchestrator.analyzePagesSequentially({
          title: 'x',
          pages: [],
          targetLanguages: ['en'],
          detectedLanguage: 'en',
        }),
      (err: Error) => err.name === 'AiAnalysisError' && err.message === 'AI_ANALYSIS_FAILED: empty_pages',
    );
  });

  test('upstream errors keep the names sessions.ts classifies (AiQuotaError / AiAnalysisError)', async () => {
    const quota = new AnalysisOrchestrator({
      gateway: createAiGateway({
        env: TEST_ENV,
        fetchImpl: makeFetch(() => jsonResponse('', 429)).fetchImpl,
        sleepImpl: async () => undefined,
      }),
    });
    await assert.rejects(
      () => quota.analyzePagesSequentially({ title: 't', pages: makeE2EPages(2), targetLanguages: ['en'], detectedLanguage: 'en' }),
      (err: Error) => err.name === 'AiQuotaError' && err.message === 'AI_QUOTA_EXCEEDED',
    );

    const broken = new AnalysisOrchestrator({
      gateway: createAiGateway({ env: { GROQ_API_KEY: 'k' }, fetchImpl: makeFetch(() => jsonResponse('', 500)).fetchImpl }),
    });
    await assert.rejects(
      () => broken.analyzePagesSequentially({ title: 't', pages: makeE2EPages(2), targetLanguages: ['en'], detectedLanguage: 'en' }),
      (err: Error) => err.name === 'AiAnalysisError' && err.message.startsWith('AI_ANALYSIS_FAILED:'),
    );

    const unconfigured = new AnalysisOrchestrator({ gateway: createAiGateway({ env: {} }) });
    await assert.rejects(
      () => unconfigured.analyzePagesSequentially({ title: 't', pages: makeE2EPages(2), targetLanguages: ['en'], detectedLanguage: 'en' }),
      (err: Error) => err.name === 'AiAnalysisError' && err.message.startsWith('AI_ANALYSIS_FAILED:'),
    );
  });

  test('analyzeSource / analyzeDocument derive a schema-valid SourceAnalysis', async () => {
    const { fetchImpl } = makeE2EFetch();
    const gateway = createAiGateway({ env: { GROQ_API_KEY: 'test-groq-key' }, fetchImpl });
    const orchestrator = new AnalysisOrchestrator({ gateway });
    const text = `Page 1 overview. ${'Algorithms analyze data step by step and measure time complexity carefully. '.repeat(40)}`;

    const analysis = await orchestrator.analyzeSource({ title: 'Algorithms 101', text, detectedLanguage: 'en' });
    SourceAnalysisSchema.parse(analysis);
    assert.equal(analysis.language, 'en');
    assert.ok(analysis.searchQueries.length >= 2 && analysis.searchQueries.length <= 4);

    const full = await orchestrator.analyzeDocument({ title: 'Algorithms 101', text, targetLanguages: ['en'] });
    assert.equal(full.educationalCategory, 'Computer Science');
    assert.equal(full.detectedScript, 'en');
    assert.ok(full.chunkCount >= 1);
    SourceAnalysisSchema.parse(full.sourceAnalysis);
    assert.ok(full.sequentialResult.pages.length >= 1);
  });

  test('evaluateQualityGate delegates to the gate with MIN_MATCH_SCORE = 80', async () => {
    const { fetchImpl } = makeFetch(() =>
      jsonResponse(JSON.stringify({ evaluations: [{ videoId: 'vid_79', score: 79 }, { videoId: 'vid_80', score: 80 }] })),
    );
    const gateway: AiGatewayClient = createAiGateway({ env: TEST_ENV, fetchImpl });
    const orchestrator = new AnalysisOrchestrator({ gateway });
    const out = await orchestrator.evaluateQualityGate({
      concept: { title: 'c', summary: 'summary' },
      candidates: ['vid_79', 'vid_80'].map((videoId) => ({
        videoId, title: 't', description: 'd', channelTitle: 'c', durationSeconds: 60,
      })),
    });
    assert.deepEqual(out.accepted.map((e) => e.videoId), ['vid_80']);
    assert.deepEqual(out.rejected.map((e) => e.videoId), ['vid_79']);
  });
});
