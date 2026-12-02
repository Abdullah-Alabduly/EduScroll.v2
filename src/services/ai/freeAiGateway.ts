import dns from 'node:dns';
import net from 'node:net';
import OpenAI from 'openai';
import {
  AiGatewayError,
  type AiGatewayClient,
  type AiGatewayOptions,
  type AiProviderName,
  type AiStageName,
  type GatewayChatMessage,
  type GatewayFallbackReason,
  type GatewayJsonRequest,
  type GatewayJsonResponse,
  type GatewayTelemetryEvent,
  GROQ_ALLOWED_FREE_MODELS,
  type GroqAllowedFreeModel,
  GROQ_BASE_URL,
  GROQ_SAFE_TOKEN_CEILING,
  OPENROUTER_BACKUP_FREE_MODELS,
  OPENROUTER_BASE_URL,
  OPENROUTER_FREE_MODEL,
} from './types.ts';

// Ensure Node undici / OpenAI SDK prefers IPv4 and disables 250ms Happy Eyeballs IPv6 interleaving.
try {
  dns.setDefaultResultOrder('ipv4first');
  net.setDefaultAutoSelectFamily?.(false);
} catch {
  // Ignore in environments where DNS/net socket ordering cannot be modified.
}

export {
  GROQ_ALLOWED_FREE_MODELS,
  OPENROUTER_FREE_MODEL,
  OPENROUTER_BACKUP_FREE_MODELS,
} from './types.ts';

const DEFAULT_GUARD_MAX_OUTPUT_TOKENS = 1400;
const MIN_WIRE_MAX_OUTPUT_TOKENS = 1800;
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RETRY_AFTER_WAIT_MS = 5_000;

const GROQ_ALLOWED_SET = new Set<string>(GROQ_ALLOWED_FREE_MODELS);
const OPENROUTER_FREE_MODEL_PATTERN = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*:free$/i;

const PLACEHOLDER_API_KEYS = new Set([
  'MY_GROQ_API_KEY',
  'MY_OPENROUTER_API_KEY',
  'YOUR_GROQ_API_KEY',
  'YOUR_OPENROUTER_API_KEY',
  'GROQ_API_KEY',
  'OPENROUTER_API_KEY',
  'CHANGEME',
  'PLACEHOLDER',
]);

interface ProviderAttemptResult {
  rawText: string;
  supportsResponseFormat: boolean;
}

interface OpenRouterExecutionResult extends ProviderAttemptResult {
  model: string;
}

class ProviderHttpError extends Error {
  public readonly status: number;
  public readonly provider: AiProviderName;
  public readonly retryAfterMs: number | null;
  public readonly responseBody: string;

  constructor(options: {
    status: number;
    provider: AiProviderName;
    message: string;
    retryAfterMs?: number | null;
    responseBody?: string;
  }) {
    super(options.message);
    this.name = 'ProviderHttpError';
    this.status = options.status;
    this.provider = options.provider;
    this.retryAfterMs = options.retryAfterMs ?? null;
    this.responseBody = options.responseBody ?? '';
  }
}

class ProviderEmptyResponseError extends Error {
  public readonly provider: AiProviderName;
  public readonly model: string;

  constructor(provider: AiProviderName, model: string) {
    super(`AI_UPSTREAM_ERROR (${provider}): empty response content from ${model}`);
    this.name = 'ProviderEmptyResponseError';
    this.provider = provider;
    this.model = model;
  }
}

/**
 * Returns true strictly when `model` is an exact entry in `GROQ_ALLOWED_FREE_MODELS`.
 */
export function isGroqFreeModelAllowed(model: string): model is GroqAllowedFreeModel {
  return typeof model === 'string' && GROQ_ALLOWED_SET.has(model);
}

/**
 * Synchronously validates that a Groq model is in the locked free whitelist.
 */
export function assertGroqFreeModel(model: string): GroqAllowedFreeModel {
  if (!isGroqFreeModelAllowed(model)) {
    throw new AiGatewayError(
      'AI_NON_FREE_MODEL_BLOCKED',
      `Blocked non-whitelisted Groq model: ${model}`,
      { provider: 'groq' },
    );
  }
  return model;
}

/**
 * Returns true strictly for `'openrouter/free'` or explicit `<vendor>/<model>:free` IDs.
 */
export function isOpenRouterFreeModelAllowed(model: string): boolean {
  if (typeof model !== 'string') {
    return false;
  }
  if (model === OPENROUTER_FREE_MODEL) {
    return true;
  }
  return OPENROUTER_FREE_MODEL_PATTERN.test(model);
}

/**
 * Synchronously blocks any paid OpenRouter model before dispatch.
 */
export function assertOpenRouterFreeModel(model: string): string {
  if (!isOpenRouterFreeModelAllowed(model)) {
    throw new AiGatewayError(
      'AI_NON_FREE_MODEL_BLOCKED',
      `Blocked paid OpenRouter model: ${model}. Only openrouter/free or *:free models are allowed.`,
      { provider: 'openrouter' },
    );
  }
  return model;
}

/**
 * Synchronously asserts free-tier model compliance for a target provider.
 */
export function assertFreeModelForProvider(provider: AiProviderName, model: string): void {
  if (provider === 'groq') {
    assertGroqFreeModel(model);
    return;
  }
  if (provider === 'openrouter') {
    assertOpenRouterFreeModel(model);
    return;
  }
  throw new AiGatewayError(
    'AI_NON_FREE_MODEL_BLOCKED',
    `Blocked model for unsupported provider: ${String(provider)}`,
  );
}

function normalizeApiKey(raw: string | undefined): string | null {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const upper = trimmed.toUpperCase();
  if (
    PLACEHOLDER_API_KEYS.has(upper) ||
    upper.startsWith('MY_') ||
    upper.startsWith('YOUR_') ||
    upper.startsWith('REPLACE_') ||
    (trimmed.startsWith('<') && trimmed.endsWith('>'))
  ) {
    return null;
  }
  return trimmed;
}

function isArabicCodePoint(code: number): boolean {
  return (
    (code >= 0x0600 && code <= 0x06ff) ||
    (code >= 0x0750 && code <= 0x077f) ||
    (code >= 0x08a0 && code <= 0x08ff) ||
    (code >= 0xfb50 && code <= 0xfdff) ||
    (code >= 0xfe70 && code <= 0xfeff)
  );
}

function isCyrillicCodePoint(code: number): boolean {
  return code >= 0x0400 && code <= 0x052f;
}

/**
 * Fast deterministic token estimator accounting for ASCII (~4 chars/token)
 * and UTF-8 Arabic/Cyrillic/multi-byte scripts (~2.4 chars/token).
 */
export function estimateGatewayTokens(text: string): number {
  if (!text) {
    return 0;
  }
  const trimmed = text.trim();
  if (!trimmed) {
    return 0;
  }

  let asciiChars = 0;
  let denseUtf8Chars = 0;

  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.codePointAt(i);
    if (code === undefined) {
      continue;
    }
    if (code > 0xffff) {
      i += 1;
    }
    if (code < 0x80) {
      asciiChars += 1;
    } else if (isArabicCodePoint(code) || isCyrillicCodePoint(code)) {
      denseUtf8Chars += 1;
    } else {
      denseUtf8Chars += 1;
    }
  }

  const estimate = Math.ceil(asciiChars / 4 + denseUtf8Chars / 2.4);
  return Math.max(1, estimate);
}

/**
 * Estimates total input tokens across chat messages, including OpenAI-style
 * message framing overhead.
 */
export function estimateMessagesTokens(messages: GatewayChatMessage[]): number {
  if (messages.length === 0) {
    return 0;
  }
  let total = 3;
  for (const message of messages) {
    total += 4;
    total += estimateGatewayTokens(message.content);
  }
  return total;
}

function findBalancedJsonEnd(input: string, startIndex: number): number {
  const stack: string[] = [];
  let inString = false;
  let escaped = false;

  for (let i = startIndex; i < input.length; i += 1) {
    const ch = input[i];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === '{' || ch === '[') {
      stack.push(ch);
    } else if (ch === '}' || ch === ']') {
      const top = stack[stack.length - 1];
      if ((ch === '}' && top === '{') || (ch === ']' && top === '[')) {
        stack.pop();
        if (stack.length === 0) {
          return i;
        }
      } else {
        return -1;
      }
    }
  }

  return -1;
}

/**
 * Strips `<think>...</think>` reasoning blocks FIRST, then strips markdown code fences
 * (```json ... ``` or ``` ... ```), and extracts the outermost JSON `{...}` or `[...]`.
 */
export function extractJsonString(raw: string): string {
  const withoutThinking = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  if (!withoutThinking) {
    return '';
  }

  let candidate = withoutThinking;

  if (candidate.startsWith('```')) {
    const withoutOpenFence = candidate.replace(/^```(?:[a-zA-Z0-9_-]+)?\s*\r?\n?/, '');
    const closingIdx = withoutOpenFence.lastIndexOf('```');
    candidate = (closingIdx >= 0 ? withoutOpenFence.slice(0, closingIdx) : withoutOpenFence).trim();
  } else if (!candidate.startsWith('{') && !candidate.startsWith('[')) {
    const fencedMatch = candidate.match(/```(?:[a-zA-Z0-9_-]+)?\s*\r?\n?([\s\S]*?)```/);
    if (fencedMatch && fencedMatch[1]) {
      candidate = fencedMatch[1].trim();
    }
  }

  let firstBalancedSlice: string | null = null;
  let firstOpeningIdx = -1;

  for (let i = 0; i < candidate.length; i += 1) {
    const ch = candidate[i];
    if (ch !== '{' && ch !== '[') {
      continue;
    }
    if (firstOpeningIdx === -1) {
      firstOpeningIdx = i;
    }
    const endIdx = findBalancedJsonEnd(candidate, i);
    if (endIdx !== -1) {
      const slice = candidate.slice(i, endIdx + 1).trim();
      if (firstBalancedSlice === null) {
        firstBalancedSlice = slice;
      }
      try {
        JSON.parse(slice);
        return slice;
      } catch {
        // Continue scanning in case earlier brackets belonged to prose.
      }
    }
  }

  if (firstBalancedSlice !== null) {
    return firstBalancedSlice;
  }

  if (firstOpeningIdx !== -1) {
    const openChar = candidate[firstOpeningIdx];
    const closeChar = openChar === '{' ? '}' : ']';
    const lastCloseIdx = candidate.lastIndexOf(closeChar);
    if (lastCloseIdx > firstOpeningIdx) {
      return candidate.slice(firstOpeningIdx, lastCloseIdx + 1).trim();
    }
    return candidate.slice(firstOpeningIdx).trim();
  }

  return candidate;
}

/**
 * Parses an HTTP `Retry-After` header (seconds or HTTP-date) into non-negative
 * milliseconds, or returns `null` if absent/invalid.
 */
export function parseRetryAfterMs(
  headerValue: string | null | undefined,
  nowMs: number = Date.now(),
): number | null {
  if (headerValue == null) {
    return null;
  }
  const trimmed = headerValue.trim();
  if (!trimmed) {
    return null;
  }

  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds)) {
      return null;
    }
    return Math.max(0, Math.round(seconds * 1000));
  }

  const parsedTimestamp = Date.parse(trimmed);
  if (Number.isNaN(parsedTimestamp)) {
    return null;
  }
  return Math.max(0, parsedTimestamp - nowMs);
}

function ensureJsonInstructionMessages(messages: GatewayChatMessage[]): GatewayChatMessage[] {
  const mentionsJson = messages.some((msg) => /\bjson\b/i.test(msg.content));
  if (mentionsJson) {
    return messages.map((msg) => ({ ...msg }));
  }

  const copied = messages.map((msg) => ({ ...msg }));
  const firstSystemIdx = copied.findIndex((msg) => msg.role === 'system');
  if (firstSystemIdx >= 0) {
    copied[firstSystemIdx] = {
      role: 'system',
      content: `${copied[firstSystemIdx].content}\n\nRespond strictly with a valid JSON object.`,
    };
    return copied;
  }

  return [
    { role: 'system', content: 'Respond strictly with a valid JSON object.' },
    ...copied,
  ];
}

function isResponseFormatUnsupportedError(status: number, body: string): boolean {
  if (status !== 400 && status !== 404) {
    return false;
  }
  return /response_format|json_object|json_schema|structured output|unsupported parameter/i.test(
    body,
  );
}

function formatApiErrorBody(err: InstanceType<typeof OpenAI.APIError>): string {
  if (typeof err.error === 'string' && err.error.trim()) {
    return err.error;
  }
  if (err.error && typeof err.error === 'object') {
    try {
      return JSON.stringify(err.error);
    } catch {
      // Fall back to error message.
    }
  }
  return err.message ?? '';
}

function extractMessageContentFromPayload(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') {
    return null;
  }
  const record = payload as { choices?: unknown };
  if (!Array.isArray(record.choices) || record.choices.length === 0) {
    return null;
  }
  const firstChoice = record.choices[0];
  if (!firstChoice || typeof firstChoice !== 'object') {
    return null;
  }
  const message = (firstChoice as { message?: unknown }).message;
  if (!message || typeof message !== 'object') {
    return null;
  }
  const content = (message as { content?: unknown }).content;
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
        parts.push((part as { text: string }).text);
      }
    }
    return parts.length > 0 ? parts.join('') : null;
  }
  return null;
}

function resolveStage(request: GatewayJsonRequest<unknown>): AiStageName | string {
  if (request.stage) {
    return request.stage;
  }
  if (request.agent === 'documentAnalyzer') {
    return 'DOCUMENT_ANALYSIS';
  }
  if (request.agent === 'searchQueryRouter') {
    return 'QUERY_GENERATION';
  }
  if (request.agent === 'qualityGateScorer') {
    return 'QUALITY_GATE_SCORING';
  }
  return 'ORCHESTRATION';
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Unified 100%-free-model AI gateway backed by the official `openai` SDK.
 * Routes primary requests to GroqCloud free models and fails over automatically
 * to `openrouter/free` and backup `:free` OpenRouter models.
 */
export class FreeAiGateway implements AiGatewayClient {
  private readonly env: Record<string, string | undefined>;
  private readonly fetchImpl: typeof fetch;
  private readonly sleepImpl: (ms: number) => Promise<void>;
  private readonly onTelemetry?: (event: GatewayTelemetryEvent) => void;
  private readonly groqBaseUrl: string;
  private readonly openRouterBaseUrl: string;
  private readonly openRouterBackupModels: readonly string[];
  private readonly defaultTimeoutMs: number;
  private readonly maxRetryAfterWaitMs: number;

  constructor(options: AiGatewayOptions = {}) {
    this.env = options.env ?? (typeof process !== 'undefined' ? process.env : {});
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.sleepImpl = options.sleepImpl ?? defaultSleep;
    this.onTelemetry = options.onTelemetry;
    this.groqBaseUrl = (options.groqBaseUrl ?? GROQ_BASE_URL).replace(/\/+$/, '');
    this.openRouterBaseUrl = (options.openRouterBaseUrl ?? OPENROUTER_BASE_URL).replace(/\/+$/, '');
    this.openRouterBackupModels = options.openRouterBackupModels ?? OPENROUTER_BACKUP_FREE_MODELS;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxRetryAfterWaitMs = options.maxRetryAfterWaitMs ?? DEFAULT_MAX_RETRY_AFTER_WAIT_MS;
  }

  private getGroqApiKey(): string | null {
    return normalizeApiKey(this.env.GROQ_API_KEY);
  }

  private getOpenRouterApiKey(): string | null {
    return normalizeApiKey(this.env.OPENROUTER_API_KEY);
  }

  public isConfigured(): { groq: boolean; openrouter: boolean; any: boolean } {
    const groq = this.getGroqApiKey() !== null;
    const openrouter = this.getOpenRouterApiKey() !== null;
    return {
      groq,
      openrouter,
      any: groq || openrouter,
    };
  }

  private createOpenAiClient(provider: AiProviderName, apiKey: string, timeoutMs: number): OpenAI {
    const baseURL = provider === 'groq' ? this.groqBaseUrl : this.openRouterBaseUrl;
    return new OpenAI({
      apiKey,
      baseURL,
      fetch: this.fetchImpl,
      maxRetries: 0,
      timeout: timeoutMs,
      ...(provider === 'openrouter'
        ? {
            defaultHeaders: {
              'HTTP-Referer': 'https://eduscroll.app',
              'X-Title': 'EduScroll',
            },
          }
        : {}),
    });
  }

  private buildOpenRouterModelChain(primaryOpenRouterModel: string): string[] {
    const chain = [primaryOpenRouterModel];
    for (const backup of this.openRouterBackupModels) {
      if (!chain.includes(backup)) {
        chain.push(backup);
      }
    }
    return chain;
  }

  public async completeJson<T = unknown>(
    request: GatewayJsonRequest<T>,
  ): Promise<GatewayJsonResponse<T>> {
    // Hard free-model runtime block runs synchronously BEFORE any key check or network call.
    assertFreeModelForProvider('groq', request.primaryModel);
    const primaryOpenRouterModel = request.openRouterModel ?? OPENROUTER_FREE_MODEL;
    assertFreeModelForProvider('openrouter', primaryOpenRouterModel);
    for (const backupModel of this.openRouterBackupModels) {
      assertFreeModelForProvider('openrouter', backupModel);
    }

    const groqKey = this.getGroqApiKey();
    const openRouterKey = this.getOpenRouterApiKey();

    if (!groqKey && !openRouterKey) {
      throw new AiGatewayError('AI_API_KEY_MISSING', 'AI_ANALYSIS_FAILED: AI_API_KEY_MISSING');
    }

    const startMs = Date.now();
    const stage = resolveStage(request);
    const preparedMessages = ensureJsonInstructionMessages(request.messages);
    const estimatedInputTokens = estimateMessagesTokens(preparedMessages);
    const guardMaxOutputTokens = request.maxOutputTokens ?? DEFAULT_GUARD_MAX_OUTPUT_TOKENS;
    const wireMaxTokens = Math.max(request.maxOutputTokens ?? MIN_WIRE_MAX_OUTPUT_TOKENS, MIN_WIRE_MAX_OUTPUT_TOKENS);
    const timeoutMs = request.timeoutMs ?? this.defaultTimeoutMs;
    const openRouterModels = this.buildOpenRouterModelChain(primaryOpenRouterModel);

    let activeProvider: AiProviderName;
    let activeModel: string;
    let fallbackUsed = false;
    let fallbackReason: GatewayFallbackReason | undefined;
    let retryAfterMs: number | undefined;
    let supportsResponseFormat = true;
    let rawText: string;

    const totalProjectedTokens = estimatedInputTokens + guardMaxOutputTokens;

    if (!groqKey && openRouterKey) {
      activeProvider = 'openrouter';
      fallbackUsed = true;
      fallbackReason = 'GROQ_KEY_MISSING';
      const result = await this.executeOpenRouterChain({
        apiKey: openRouterKey,
        models: openRouterModels,
        messages: preparedMessages,
        wireMaxTokens,
        temperature: request.temperature,
        timeoutMs,
        useResponseFormat: true,
        onRetryAfter: (ms) => {
          retryAfterMs = ms;
        },
      });
      activeModel = result.model;
      rawText = result.rawText;
      supportsResponseFormat = result.supportsResponseFormat;
    } else if (totalProjectedTokens > GROQ_SAFE_TOKEN_CEILING && openRouterKey) {
      activeProvider = 'openrouter';
      fallbackUsed = true;
      fallbackReason = 'TOKEN_LIMIT_GUARD';
      const result = await this.executeOpenRouterChain({
        apiKey: openRouterKey,
        models: openRouterModels,
        messages: preparedMessages,
        wireMaxTokens,
        temperature: request.temperature,
        timeoutMs,
        useResponseFormat: true,
        onRetryAfter: (ms) => {
          retryAfterMs = ms;
        },
      });
      activeModel = result.model;
      rawText = result.rawText;
      supportsResponseFormat = result.supportsResponseFormat;
    } else {
      activeProvider = 'groq';
      activeModel = request.primaryModel;

      try {
        const groqResult = await this.callProviderChatCompletion({
          provider: 'groq',
          apiKey: groqKey!,
          model: activeModel,
          messages: preparedMessages,
          wireMaxTokens,
          temperature: request.temperature,
          timeoutMs,
          useResponseFormat: true,
        });
        rawText = groqResult.rawText;
        supportsResponseFormat = groqResult.supportsResponseFormat;
      } catch (err) {
        if (err instanceof AiGatewayError && err.code === 'AI_NON_FREE_MODEL_BLOCKED') {
          throw err;
        }
        const failure = await this.handlePrimaryGroqFailure({
          err,
          groqKey: groqKey!,
          openRouterKey,
          primaryModel: request.primaryModel,
          openRouterModels,
          messages: preparedMessages,
          wireMaxTokens,
          temperature: request.temperature,
          timeoutMs,
        });

        activeProvider = failure.provider;
        activeModel = failure.model;
        fallbackUsed = failure.fallbackUsed;
        fallbackReason = failure.fallbackReason;
        if (failure.retryAfterMs !== undefined) {
          retryAfterMs = failure.retryAfterMs;
        }
        rawText = failure.rawText;
        supportsResponseFormat = failure.supportsResponseFormat;
      }
    }

    let parsedData: T;
    let finalRawText = rawText;
    let repairUsed = false;

    try {
      parsedData = this.parseAndValidate(finalRawText, request.validate);
    } catch (firstErr) {
      repairUsed = true;
      const errorDetail = firstErr instanceof Error ? firstErr.message : String(firstErr);
      const repairMessages: GatewayChatMessage[] = [
        ...preparedMessages,
        { role: 'assistant', content: finalRawText },
        {
          role: 'user',
          content: `Your previous JSON response failed parsing or schema validation (${errorDetail}). Return ONLY a valid, complete JSON object that fixes this exact error, with no markdown fences or extra prose.`,
        },
      ];

      const activeKey = activeProvider === 'groq' ? groqKey! : openRouterKey!;
      let repairedRawText: string;

      try {
        if (activeProvider === 'openrouter') {
          const repairChain = [
            activeModel,
            ...openRouterModels.filter((m) => m !== activeModel),
          ];
          const repairResult = await this.executeOpenRouterChain({
            apiKey: activeKey,
            models: repairChain,
            messages: repairMessages,
            wireMaxTokens,
            temperature: request.temperature,
            timeoutMs,
            useResponseFormat: supportsResponseFormat,
            onRetryAfter: (ms) => {
              retryAfterMs = ms;
            },
          });
          activeModel = repairResult.model;
          repairedRawText = repairResult.rawText;
        } else {
          const repairResult = await this.callProviderChatCompletion({
            provider: 'groq',
            apiKey: activeKey,
            model: activeModel,
            messages: repairMessages,
            wireMaxTokens,
            temperature: request.temperature,
            timeoutMs,
            useResponseFormat: supportsResponseFormat,
          });
          repairedRawText = repairResult.rawText;
        }
      } catch (repairRequestErr) {
        if (repairRequestErr instanceof AiGatewayError) {
          throw repairRequestErr;
        }
        const msg =
          repairRequestErr instanceof Error ? repairRequestErr.message : String(repairRequestErr);
        throw new AiGatewayError(
          'AI_JSON_PARSE_FAILED',
          `AI_JSON_PARSE_FAILED: repair request failed (${msg})`,
          {
            provider: activeProvider,
            status: repairRequestErr instanceof ProviderHttpError ? repairRequestErr.status : undefined,
          },
        );
      }

      try {
        parsedData = this.parseAndValidate(repairedRawText, request.validate);
        finalRawText = repairedRawText;
      } catch (repairParseErr) {
        const repairErrMsg =
          repairParseErr instanceof Error ? repairParseErr.message : String(repairParseErr);
        throw new AiGatewayError(
          'AI_JSON_PARSE_FAILED',
          `AI_JSON_PARSE_FAILED: ${repairErrMsg}`,
          { provider: activeProvider },
        );
      }
    }

    const latencyMs = Math.max(0, Date.now() - startMs);
    const telemetry: GatewayTelemetryEvent = {
      stage,
      agent: request.agent,
      provider: activeProvider,
      model: activeModel,
      fallbackUsed,
      estimatedTokens: estimatedInputTokens,
      latencyMs,
      ...(fallbackReason ? { fallbackReason } : {}),
      ...(repairUsed ? { repairUsed } : {}),
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    };

    this.emitTelemetry(telemetry);

    return {
      data: parsedData,
      rawText: finalRawText,
      telemetry,
    };
  }

  private parseAndValidate<T>(rawText: string, validate?: (parsed: unknown) => T): T {
    const jsonString = extractJsonString(rawText);
    const parsed: unknown = JSON.parse(jsonString);
    return validate ? validate(parsed) : (parsed as T);
  }

  private emitTelemetry(telemetry: GatewayTelemetryEvent): void {
    console.log(
      JSON.stringify({
        ts: new Date().toISOString(),
        level: 'info',
        event: 'ai.gateway_telemetry',
        stage: telemetry.stage,
        agent: telemetry.agent,
        provider: telemetry.provider,
        model: telemetry.model,
        fallbackUsed: telemetry.fallbackUsed,
        estimatedTokens: telemetry.estimatedTokens,
        latencyMs: telemetry.latencyMs,
        ...(telemetry.fallbackReason ? { fallbackReason: telemetry.fallbackReason } : {}),
        ...(telemetry.repairUsed ? { repairUsed: telemetry.repairUsed } : {}),
        ...(telemetry.retryAfterMs !== undefined ? { retryAfterMs: telemetry.retryAfterMs } : {}),
      }),
    );
    this.onTelemetry?.(telemetry);
  }

  private async handlePrimaryGroqFailure(params: {
    err: unknown;
    groqKey: string;
    openRouterKey: string | null;
    primaryModel: string;
    openRouterModels: string[];
    messages: GatewayChatMessage[];
    wireMaxTokens: number;
    temperature?: number;
    timeoutMs: number;
  }): Promise<{
    provider: AiProviderName;
    model: string;
    fallbackUsed: boolean;
    fallbackReason?: GatewayFallbackReason;
    retryAfterMs?: number;
    rawText: string;
    supportsResponseFormat: boolean;
  }> {
    const { err, groqKey, openRouterKey } = params;

    if (err instanceof ProviderHttpError && err.status === 429) {
      const parsedRetryAfter = err.retryAfterMs;
      if (parsedRetryAfter !== null && parsedRetryAfter > 0) {
        const waitMs = Math.min(parsedRetryAfter, this.maxRetryAfterWaitMs);
        if (waitMs > 0) {
          await this.sleepImpl(waitMs);
        }
      }

      if (openRouterKey) {
        let openRouterRetryAfter: number | undefined = parsedRetryAfter ?? undefined;
        const orResult = await this.executeOpenRouterChain({
          apiKey: openRouterKey,
          models: params.openRouterModels,
          messages: params.messages,
          wireMaxTokens: params.wireMaxTokens,
          temperature: params.temperature,
          timeoutMs: params.timeoutMs,
          useResponseFormat: true,
          onRetryAfter: (ms) => {
            openRouterRetryAfter = ms;
          },
        });
        return {
          provider: 'openrouter',
          model: orResult.model,
          fallbackUsed: true,
          fallbackReason: 'HTTP_429',
          retryAfterMs: openRouterRetryAfter,
          rawText: orResult.rawText,
          supportsResponseFormat: orResult.supportsResponseFormat,
        };
      }

      try {
        const retryResult = await this.callProviderChatCompletion({
          provider: 'groq',
          apiKey: groqKey,
          model: params.primaryModel,
          messages: params.messages,
          wireMaxTokens: params.wireMaxTokens,
          temperature: params.temperature,
          timeoutMs: params.timeoutMs,
          useResponseFormat: true,
        });
        return {
          provider: 'groq',
          model: params.primaryModel,
          fallbackUsed: false,
          retryAfterMs: parsedRetryAfter ?? undefined,
          rawText: retryResult.rawText,
          supportsResponseFormat: retryResult.supportsResponseFormat,
        };
      } catch (retryErr) {
        if (retryErr instanceof ProviderHttpError && retryErr.status === 429) {
          throw new AiGatewayError('AI_QUOTA_EXCEEDED', 'AI_QUOTA_EXCEEDED', {
            status: 429,
            provider: 'groq',
          });
        }
        throw this.toGatewayError(retryErr, 'groq');
      }
    }

    if (openRouterKey) {
      let reason: GatewayFallbackReason = 'GROQ_REQUEST_FAILED';
      if (err instanceof ProviderHttpError) {
        if (err.status === 413) {
          reason = 'HTTP_413';
        } else if (err.status >= 500 && err.status < 600) {
          reason = 'HTTP_5XX';
        }
      }

      let openRouterRetryAfter: number | undefined;
      const orResult = await this.executeOpenRouterChain({
        apiKey: openRouterKey,
        models: params.openRouterModels,
        messages: params.messages,
        wireMaxTokens: params.wireMaxTokens,
        temperature: params.temperature,
        timeoutMs: params.timeoutMs,
        useResponseFormat: true,
        onRetryAfter: (ms) => {
          openRouterRetryAfter = ms;
        },
      });
      return {
        provider: 'openrouter',
        model: orResult.model,
        fallbackUsed: true,
        fallbackReason: reason,
        retryAfterMs: openRouterRetryAfter,
        rawText: orResult.rawText,
        supportsResponseFormat: orResult.supportsResponseFormat,
      };
    }

    throw this.toGatewayError(err, 'groq');
  }

  private async executeOpenRouterChain(params: {
    apiKey: string;
    models: string[];
    messages: GatewayChatMessage[];
    wireMaxTokens: number;
    temperature?: number;
    timeoutMs: number;
    useResponseFormat: boolean;
    onRetryAfter?: (retryAfterMs: number) => void;
  }): Promise<OpenRouterExecutionResult> {
    let lastError: unknown;
    let saw429 = false;

    for (let i = 0; i < params.models.length; i += 1) {
      const model = params.models[i]!;
      const hasNextModel = i < params.models.length - 1;

      try {
        const result = await this.callProviderChatCompletion({
          provider: 'openrouter',
          apiKey: params.apiKey,
          model,
          messages: params.messages,
          wireMaxTokens: params.wireMaxTokens,
          temperature: params.temperature,
          timeoutMs: params.timeoutMs,
          useResponseFormat: params.useResponseFormat,
        });
        return { ...result, model };
      } catch (err) {
        if (err instanceof AiGatewayError && err.code === 'AI_NON_FREE_MODEL_BLOCKED') {
          throw err;
        }
        lastError = err;

        if (err instanceof ProviderEmptyResponseError) {
          if (hasNextModel) {
            continue;
          }
          throw this.toGatewayError(err, 'openrouter');
        }

        if (err instanceof ProviderHttpError) {
          if (err.status === 429) {
            saw429 = true;
            if (err.retryAfterMs !== null) {
              params.onRetryAfter?.(err.retryAfterMs);
            }
            if (hasNextModel) {
              continue;
            }
            // No backup models remain: retry the final model once if Retry-After fits cap.
            if (err.retryAfterMs !== null && err.retryAfterMs <= this.maxRetryAfterWaitMs) {
              if (err.retryAfterMs > 0) {
                await this.sleepImpl(err.retryAfterMs);
              }
              try {
                const retryResult = await this.callProviderChatCompletion({
                  provider: 'openrouter',
                  apiKey: params.apiKey,
                  model,
                  messages: params.messages,
                  wireMaxTokens: params.wireMaxTokens,
                  temperature: params.temperature,
                  timeoutMs: params.timeoutMs,
                  useResponseFormat: params.useResponseFormat,
                });
                return { ...retryResult, model };
              } catch (retryErr) {
                lastError = retryErr;
                if (retryErr instanceof ProviderHttpError && retryErr.status === 429) {
                  throw new AiGatewayError('AI_QUOTA_EXCEEDED', 'AI_QUOTA_EXCEEDED', {
                    status: 429,
                    provider: 'openrouter',
                  });
                }
                throw this.toGatewayError(retryErr, 'openrouter');
              }
            }
            throw new AiGatewayError('AI_QUOTA_EXCEEDED', 'AI_QUOTA_EXCEEDED', {
              status: 429,
              provider: 'openrouter',
            });
          }

          if (err.status >= 500 && err.status < 600 && hasNextModel) {
            continue;
          }
        }

        throw this.toGatewayError(err, 'openrouter');
      }
    }

    if (saw429) {
      throw new AiGatewayError('AI_QUOTA_EXCEEDED', 'AI_QUOTA_EXCEEDED', {
        status: 429,
        provider: 'openrouter',
      });
    }
    throw this.toGatewayError(lastError, 'openrouter');
  }

  private toGatewayError(err: unknown, provider: AiProviderName): AiGatewayError {
    if (err instanceof AiGatewayError) {
      return err;
    }
    if (err instanceof ProviderHttpError) {
      if (err.status === 429) {
        return new AiGatewayError('AI_QUOTA_EXCEEDED', 'AI_QUOTA_EXCEEDED', {
          status: 429,
          provider: err.provider,
        });
      }
      return new AiGatewayError('AI_UPSTREAM_ERROR', err.message, {
        status: err.status,
        provider: err.provider,
      });
    }
    if (err instanceof ProviderEmptyResponseError) {
      return new AiGatewayError('AI_UPSTREAM_ERROR', err.message, {
        status: 200,
        provider: err.provider,
      });
    }
    const message = err instanceof Error ? err.message : String(err);
    return new AiGatewayError('AI_UPSTREAM_ERROR', `AI_UPSTREAM_ERROR: ${message}`, { provider });
  }

  private async callProviderChatCompletion(params: {
    provider: AiProviderName;
    apiKey: string;
    model: string;
    messages: GatewayChatMessage[];
    wireMaxTokens: number;
    temperature?: number;
    timeoutMs: number;
    useResponseFormat: boolean;
  }): Promise<ProviderAttemptResult> {
    assertFreeModelForProvider(params.provider, params.model);
    const client = this.createOpenAiClient(params.provider, params.apiKey, params.timeoutMs);

    const attemptRequest = async (withResponseFormat: boolean): Promise<ProviderAttemptResult> => {
      try {
        const completion = await client.chat.completions.create({
          model: params.model,
          messages: params.messages,
          max_tokens: params.wireMaxTokens,
          ...(params.temperature !== undefined ? { temperature: params.temperature } : {}),
          ...(withResponseFormat ? { response_format: { type: 'json_object' } } : {}),
        });

        const content = extractMessageContentFromPayload(completion);
        if (content === null || !content.trim()) {
          throw new ProviderEmptyResponseError(params.provider, params.model);
        }

        return {
          rawText: content,
          supportsResponseFormat: withResponseFormat,
        };
      } catch (err) {
        if (
          err instanceof AiGatewayError ||
          err instanceof ProviderHttpError ||
          err instanceof ProviderEmptyResponseError
        ) {
          throw err;
        }
        if (
          err instanceof OpenAI.APIConnectionTimeoutError ||
          err instanceof OpenAI.APIUserAbortError
        ) {
          throw new AiGatewayError(
            'AI_TIMEOUT',
            `AI_TIMEOUT: ${params.provider} request timed out after ${params.timeoutMs}ms`,
            { provider: params.provider },
          );
        }
        if (err instanceof OpenAI.APIError) {
          const status = err.status ?? 500;
          const retryAfterMs = parseRetryAfterMs(err.headers?.get?.('retry-after'));
          const responseBody = formatApiErrorBody(err);
          throw new ProviderHttpError({
            status,
            provider: params.provider,
            retryAfterMs,
            responseBody,
            message: `AI_UPSTREAM_ERROR (${params.provider} HTTP ${status}): ${responseBody.slice(0, 300)}`,
          });
        }
        if (err instanceof OpenAI.APIConnectionError) {
          if (err.cause instanceof AiGatewayError) {
            throw err.cause;
          }
          const causeMessage = err.cause instanceof Error ? err.cause.message : err.message;
          throw new AiGatewayError(
            'AI_UPSTREAM_ERROR',
            `AI_UPSTREAM_ERROR (${params.provider}): ${causeMessage}`,
            { provider: params.provider },
          );
        }
        const message = err instanceof Error ? err.message : String(err);
        throw new AiGatewayError(
          'AI_UPSTREAM_ERROR',
          `AI_UPSTREAM_ERROR (${params.provider}): ${message}`,
          { provider: params.provider },
        );
      }
    };

    try {
      return await attemptRequest(params.useResponseFormat);
    } catch (err) {
      if (
        params.useResponseFormat &&
        err instanceof ProviderHttpError &&
        isResponseFormatUnsupportedError(err.status, err.responseBody)
      ) {
        return await attemptRequest(false);
      }
      throw err;
    }
  }
}

/**
 * Creates a configured FreeAiGateway instance.
 */
export function createFreeAiGateway(options?: AiGatewayOptions): FreeAiGateway {
  return new FreeAiGateway(options);
}

/**
 * Backward-compatible alias for `createFreeAiGateway`.
 */
export const createAiGateway = createFreeAiGateway;

/**
 * Default shared FreeAiGateway instance backed by `process.env`.
 */
export const defaultFreeAiGateway: FreeAiGateway = new FreeAiGateway();

/**
 * Backward-compatible alias for `defaultFreeAiGateway`.
 */
export const defaultAiGateway: FreeAiGateway = defaultFreeAiGateway;
