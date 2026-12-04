import dns from 'node:dns';
import net from 'node:net';
import OpenAI from 'openai';
import {
  AGENT_MODELS,
  AiGatewayError,
  type AiAgentName,
  type AiGatewayClient,
  type AiGatewayOptions,
  type AiProviderName,
  type AiStageName,
  CIRCUIT_BREAKER_5XX_THRESHOLD,
  CIRCUIT_BREAKER_MAX_COOLDOWN_MS,
  CIRCUIT_BREAKER_MIN_COOLDOWN_MS,
  DEFAULT_MAX_GLOBAL_CONCURRENCY,
  type GatewayChatMessage,
  type GatewayFallbackReason,
  type GatewayJsonRequest,
  type GatewayJsonResponse,
  type GatewayTelemetryEvent,
  GROQ_ALLOWED_FREE_MODELS,
  type GroqAllowedFreeModel,
  GROQ_BASE_URL,
  OPENROUTER_BACKUP_FREE_MODELS,
  OPENROUTER_BASE_URL,
  OPENROUTER_DEFAULT_STAGE_MODELS,
  OPENROUTER_FREE_MODEL,
  OPENROUTER_STAGE_ENV_VARS,
  type OpenRouterStageKey,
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
  OPENROUTER_DEFAULT_STAGE_MODELS,
  OPENROUTER_STAGE_ENV_VARS,
} from './types.ts';

const DEFAULT_GUARD_MAX_OUTPUT_TOKENS = 1400;
const MIN_WIRE_MAX_OUTPUT_TOKENS = 1800;
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RETRY_AFTER_WAIT_MS = 5_000;
const MAX_ALLOWED_GLOBAL_CONCURRENCY = 32;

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
  fallbackUsed: boolean;
  fallbackReason?: GatewayFallbackReason;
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
 * Race-free FIFO async semaphore coordinating concurrent Pass 1 and Pass 2 LLM calls.
 */
class AsyncSemaphore {
  private readonly maxConcurrency: number;
  private activeCount: number;
  private readonly waitQueue: Array<() => void>;

  constructor(maxConcurrency: number) {
    this.maxConcurrency = Math.max(1, Math.min(MAX_ALLOWED_GLOBAL_CONCURRENCY, Math.floor(maxConcurrency)));
    this.activeCount = 0;
    this.waitQueue = [];
  }

  public getMaxConcurrency(): number {
    return this.maxConcurrency;
  }

  public getActiveCount(): number {
    return this.activeCount;
  }

  public async acquire(): Promise<void> {
    if (this.activeCount < this.maxConcurrency) {
      this.activeCount += 1;
      return;
    }
    await new Promise<void>((resolve) => {
      this.waitQueue.push(resolve);
    });
  }

  public release(): void {
    const next = this.waitQueue.shift();
    if (next) {
      // Hand off permit directly to the next queued waiter without dropping activeCount.
      next();
    } else {
      this.activeCount = Math.max(0, this.activeCount - 1);
    }
  }

  public async run<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await fn();
    } finally {
      this.release();
    }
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

function parseEnforceFreeOnly(
  explicit: boolean | undefined,
  envValue: string | undefined,
): boolean {
  if (typeof explicit === 'boolean') {
    return explicit;
  }
  const normalized = envValue?.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
    return true;
  }
  return false;
}

function parseMaxGlobalConcurrency(
  explicit: number | undefined,
  envValue: string | undefined,
): number {
  if (typeof explicit === 'number' && Number.isFinite(explicit) && explicit >= 1) {
    return Math.min(MAX_ALLOWED_GLOBAL_CONCURRENCY, Math.floor(explicit));
  }
  if (envValue && envValue.trim()) {
    const parsed = Number(envValue.trim());
    if (Number.isFinite(parsed) && parsed >= 1) {
      return Math.min(MAX_ALLOWED_GLOBAL_CONCURRENCY, Math.floor(parsed));
    }
  }
  return DEFAULT_MAX_GLOBAL_CONCURRENCY;
}

function parseModelList(raw: string | undefined): string[] {
  if (!raw) {
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function defaultGroqModelForAgent(agent: AiAgentName): GroqAllowedFreeModel {
  if (agent === 'searchQueryRouter') {
    return AGENT_MODELS.searchQueryRouter;
  }
  if (agent === 'qualityGateScorer') {
    return AGENT_MODELS.qualityGateScorer;
  }
  return AGENT_MODELS.documentAnalyzer;
}

/**
 * Resolves the OpenRouter per-stage model bucket from agent & stage metadata.
 */
export function resolveOpenRouterStageKey(
  agent: AiAgentName,
  stage?: string,
): OpenRouterStageKey {
  const normalized = (stage ?? '').trim().toUpperCase();
  if (normalized) {
    if (
      normalized.includes('PASS_0') ||
      normalized.includes('PASS0') ||
      normalized.includes('CONTEXT_LOCK')
    ) {
      return 'pass0';
    }
    if (normalized.includes('QUERY')) {
      return 'query';
    }
    if (
      normalized.includes('JUDGE') ||
      normalized.includes('QUALITY_GATE') ||
      normalized.includes('SCORING')
    ) {
      return 'judge';
    }
    if (
      normalized.includes('PASS_1') ||
      normalized.includes('PASS1') ||
      normalized.includes('CURRICULUM') ||
      normalized.includes('DOCUMENT_ANALYSIS') ||
      normalized.includes('EXTRACT')
    ) {
      return 'extractor';
    }
  }
  if (agent === 'searchQueryRouter') {
    return 'query';
  }
  if (agent === 'qualityGateScorer') {
    return 'judge';
  }
  return 'extractor';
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

function circuitKey(provider: AiProviderName, model: string): string {
  return `${provider}:${model}`;
}

/**
 * Unified OpenRouter-First AI gateway backed by the official `openai` SDK.
 * - Primary hub: OpenRouter with env-driven per-stage model chains
 *   (`OPENROUTER_PASS0_MODELS`, `OPENROUTER_EXTRACTOR_MODELS`,
 *    `OPENROUTER_QUERY_MODELS`, `OPENROUTER_JUDGE_MODELS`).
 * - Optional strict free-only mode gated by `AI_ENFORCE_FREE_ONLY=true`.
 * - In-memory per-model Circuit Breaker (`modelCooldownUntil`, 60s-180s cooldown
 *   on HTTP 429 or repeated 5xx) so concurrent workers skip rate-limited models.
 * - Shared Global Concurrency Semaphore (`AI_MAX_GLOBAL_CONCURRENCY`, default 3).
 * - Legacy fallback: Groq when `OPENROUTER_API_KEY` is absent.
 */
export class FreeAiGateway implements AiGatewayClient {
  private readonly env: Record<string, string | undefined>;
  private readonly fetchImpl: typeof fetch;
  private readonly sleepImpl: (ms: number) => Promise<void>;
  private readonly nowImpl: () => number;
  private readonly onTelemetry?: (event: GatewayTelemetryEvent) => void;
  private readonly groqBaseUrl: string;
  private readonly openRouterBaseUrl: string;
  private readonly openRouterBackupModels: readonly string[];
  private readonly hasExplicitBackupModels: boolean;
  private readonly enforceFreeOnlyOverride?: boolean;
  private readonly defaultTimeoutMs: number;
  private readonly maxRetryAfterWaitMs: number;
  private readonly circuitBreakerMinCooldownMs: number;
  private readonly circuitBreakerMaxCooldownMs: number;
  private readonly circuitBreaker5xxThreshold: number;
  private readonly semaphore: AsyncSemaphore;

  /** Per-model circuit breaker cooldown deadline (epoch ms). Key: `${provider}:${model}`. */
  private readonly modelCooldownUntil: Map<string, number>;
  private readonly modelCooldownReason: Map<string, 'HTTP_429' | 'HTTP_5XX'>;
  private readonly modelConsecutive5xx: Map<string, number>;
  private readonly modelTripCount: Map<string, number>;

  constructor(options: AiGatewayOptions = {}) {
    this.env = options.env ?? (typeof process !== 'undefined' ? process.env : {});
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.sleepImpl = options.sleepImpl ?? defaultSleep;
    this.nowImpl = options.nowImpl ?? (() => Date.now());
    this.onTelemetry = options.onTelemetry;
    this.groqBaseUrl = (options.groqBaseUrl ?? GROQ_BASE_URL).replace(/\/+$/, '');
    this.openRouterBaseUrl = (options.openRouterBaseUrl ?? OPENROUTER_BASE_URL).replace(/\/+$/, '');
    this.hasExplicitBackupModels = Array.isArray(options.openRouterBackupModels);
    this.openRouterBackupModels = options.openRouterBackupModels ?? OPENROUTER_BACKUP_FREE_MODELS;
    this.enforceFreeOnlyOverride = options.enforceFreeOnly;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxRetryAfterWaitMs = options.maxRetryAfterWaitMs ?? DEFAULT_MAX_RETRY_AFTER_WAIT_MS;
    this.circuitBreakerMinCooldownMs = Math.max(
      1_000,
      options.circuitBreakerMinCooldownMs ?? CIRCUIT_BREAKER_MIN_COOLDOWN_MS,
    );
    this.circuitBreakerMaxCooldownMs = Math.max(
      this.circuitBreakerMinCooldownMs,
      options.circuitBreakerMaxCooldownMs ?? CIRCUIT_BREAKER_MAX_COOLDOWN_MS,
    );
    this.circuitBreaker5xxThreshold = Math.max(
      1,
      Math.floor(options.circuitBreaker5xxThreshold ?? CIRCUIT_BREAKER_5XX_THRESHOLD),
    );
    const maxConcurrency = parseMaxGlobalConcurrency(
      options.maxGlobalConcurrency,
      this.env.AI_MAX_GLOBAL_CONCURRENCY,
    );
    this.semaphore = new AsyncSemaphore(maxConcurrency);
    this.modelCooldownUntil = new Map<string, number>();
    this.modelCooldownReason = new Map<string, 'HTTP_429' | 'HTTP_5XX'>();
    this.modelConsecutive5xx = new Map<string, number>();
    this.modelTripCount = new Map<string, number>();
  }

  private getGroqApiKey(): string | null {
    return normalizeApiKey(this.env.GROQ_API_KEY);
  }

  private getOpenRouterApiKey(): string | null {
    return normalizeApiKey(this.env.OPENROUTER_API_KEY);
  }

  public isFreeOnlyEnforced(): boolean {
    return parseEnforceFreeOnly(this.enforceFreeOnlyOverride, this.env.AI_ENFORCE_FREE_ONLY);
  }

  public getMaxGlobalConcurrency(): number {
    return this.semaphore.getMaxConcurrency();
  }

  public getActiveConcurrency(): number {
    return this.semaphore.getActiveCount();
  }

  public isConfigured(): { groq: boolean; openrouter: boolean; any: boolean } {
    const groq = this.getGroqApiKey() !== null;
    const openrouter = this.getOpenRouterApiKey() !== null;
    return {
      groq,
      openrouter,
      any: openrouter || groq,
    };
  }

  /**
   * Returns true if the given provider/model is currently tripped in circuit-breaker cooldown.
   */
  public isModelCoolingDown(provider: AiProviderName, model: string): boolean {
    return this.getModelCooldownRemainingMs(provider, model) > 0;
  }

  /**
   * Remaining circuit-breaker cooldown milliseconds for a provider/model (0 if healthy/expired).
   */
  public getModelCooldownRemainingMs(provider: AiProviderName, model: string): number {
    const key = circuitKey(provider, model);
    const until = this.modelCooldownUntil.get(key);
    if (until === undefined) {
      return 0;
    }
    const remaining = until - this.nowImpl();
    if (remaining <= 0) {
      this.modelCooldownUntil.delete(key);
      this.modelCooldownReason.delete(key);
      return 0;
    }
    return remaining;
  }

  public resetCircuitBreaker(): void {
    this.modelCooldownUntil.clear();
    this.modelCooldownReason.clear();
    this.modelConsecutive5xx.clear();
    this.modelTripCount.clear();
  }

  private recordModelSuccess(provider: AiProviderName, model: string): void {
    const key = circuitKey(provider, model);
    this.modelConsecutive5xx.delete(key);
    this.modelCooldownUntil.delete(key);
    this.modelCooldownReason.delete(key);
    this.modelTripCount.delete(key);
  }

  private tripCircuitBreaker(
    provider: AiProviderName,
    model: string,
    reason: 'HTTP_429' | 'HTTP_5XX',
    retryAfterMs?: number | null,
  ): number {
    const key = circuitKey(provider, model);
    const nextTripCount = (this.modelTripCount.get(key) ?? 0) + 1;
    this.modelTripCount.set(key, nextTripCount);

    // Escalate 60s -> 120s -> 180s (clamped to [minCooldownMs, maxCooldownMs]).
    const escalatedMs = this.circuitBreakerMinCooldownMs * nextTripCount;
    const hintedMs =
      typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs) && retryAfterMs > 0
        ? retryAfterMs
        : 0;
    const cooldownMs = Math.min(
      this.circuitBreakerMaxCooldownMs,
      Math.max(this.circuitBreakerMinCooldownMs, escalatedMs, hintedMs),
    );
    this.modelCooldownUntil.set(key, this.nowImpl() + cooldownMs);
    this.modelCooldownReason.set(key, reason);
    return cooldownMs;
  }

  private recordModel429(provider: AiProviderName, model: string, retryAfterMs?: number | null): number {
    const key = circuitKey(provider, model);
    this.modelConsecutive5xx.delete(key);
    return this.tripCircuitBreaker(provider, model, 'HTTP_429', retryAfterMs);
  }

  private recordModel5xx(provider: AiProviderName, model: string): { tripped: boolean; cooldownMs: number } {
    const key = circuitKey(provider, model);
    const nextCount = (this.modelConsecutive5xx.get(key) ?? 0) + 1;
    this.modelConsecutive5xx.set(key, nextCount);
    if (nextCount >= this.circuitBreaker5xxThreshold) {
      this.modelConsecutive5xx.delete(key);
      const cooldownMs = this.tripCircuitBreaker(provider, model, 'HTTP_5XX', null);
      return { tripped: true, cooldownMs };
    }
    return { tripped: false, cooldownMs: 0 };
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

  /**
   * Resolves the ordered OpenRouter model chain for a given stage.
   * Priority:
   * 1. Explicit `request.openRouterModel` (prepended if provided)
   * 2. Explicit `request.openRouterModels` (if provided)
   * 3. Stage env var (`OPENROUTER_PASS0_MODELS`, `OPENROUTER_EXTRACTOR_MODELS`,
   *    `OPENROUTER_QUERY_MODELS`, `OPENROUTER_JUDGE_MODELS`)
   * 4. Free-only chain (`openrouter/free` + `openRouterBackupModels`) when `AI_ENFORCE_FREE_ONLY=true`
   * 5. Production default stage chain (`OPENROUTER_DEFAULT_STAGE_MODELS[stageKey]`)
   */
  public resolveOpenRouterModelsForRequest(
    request: Pick<GatewayJsonRequest<unknown>, 'agent' | 'stage' | 'openRouterModel' | 'openRouterModels'>,
  ): string[] {
    const enforceFreeOnly = this.isFreeOnlyEnforced();
    const stageKey = resolveOpenRouterStageKey(request.agent, request.stage);
    const envVarName = OPENROUTER_STAGE_ENV_VARS[stageKey];
    const envModels = parseModelList(this.env[envVarName]);

    const chain: string[] = [];
    const pushUnique = (model: string | undefined): void => {
      const trimmed = model?.trim();
      if (!trimmed || chain.includes(trimmed)) {
        return;
      }
      chain.push(trimmed);
    };

    if (request.openRouterModel) {
      pushUnique(request.openRouterModel);
    }

    if (request.openRouterModels && request.openRouterModels.length > 0) {
      for (const m of request.openRouterModels) {
        pushUnique(m);
      }
    } else if (envModels.length > 0) {
      for (const m of envModels) {
        pushUnique(m);
      }
    } else if (enforceFreeOnly) {
      pushUnique(OPENROUTER_FREE_MODEL);
      for (const backup of this.openRouterBackupModels) {
        pushUnique(backup);
      }
    } else {
      for (const m of OPENROUTER_DEFAULT_STAGE_MODELS[stageKey]) {
        pushUnique(m);
      }
    }

    if (this.hasExplicitBackupModels) {
      for (const backup of this.openRouterBackupModels) {
        pushUnique(backup);
      }
    }

    return chain;
  }

  public async completeJson<T = unknown>(
    request: GatewayJsonRequest<T>,
  ): Promise<GatewayJsonResponse<T>> {
    const enforceFreeOnly = this.isFreeOnlyEnforced();
    const resolvedGroqModel = request.primaryModel ?? defaultGroqModelForAgent(request.agent);
    const openRouterModels = this.resolveOpenRouterModelsForRequest(request);

    // Hard free-model runtime block runs synchronously BEFORE any key check or network call
    // whenever AI_ENFORCE_FREE_ONLY=true.
    if (enforceFreeOnly) {
      if (request.primaryModel) {
        assertFreeModelForProvider('groq', request.primaryModel);
      }
      for (const model of openRouterModels) {
        assertFreeModelForProvider('openrouter', model);
      }
      for (const backupModel of this.openRouterBackupModels) {
        assertFreeModelForProvider('openrouter', backupModel);
      }
    }

    const openRouterKey = this.getOpenRouterApiKey();
    const groqKey = this.getGroqApiKey();

    if (!openRouterKey && !groqKey) {
      throw new AiGatewayError('AI_API_KEY_MISSING', 'AI_ANALYSIS_FAILED: AI_API_KEY_MISSING');
    }

    return this.semaphore.run(async () =>
      this.executeCompleteJson({
        request,
        openRouterKey,
        groqKey,
        resolvedGroqModel,
        openRouterModels,
      }),
    );
  }

  private async executeCompleteJson<T>(params: {
    request: GatewayJsonRequest<T>;
    openRouterKey: string | null;
    groqKey: string | null;
    resolvedGroqModel: string;
    openRouterModels: string[];
  }): Promise<GatewayJsonResponse<T>> {
    const { request, openRouterKey, groqKey, resolvedGroqModel, openRouterModels } = params;

    const startMs = this.nowImpl();
    const stage = resolveStage(request);
    const preparedMessages = ensureJsonInstructionMessages(request.messages);
    const estimatedInputTokens = estimateMessagesTokens(preparedMessages);
    const wireMaxTokens = Math.max(
      request.maxOutputTokens ?? DEFAULT_GUARD_MAX_OUTPUT_TOKENS,
      MIN_WIRE_MAX_OUTPUT_TOKENS,
    );
    const timeoutMs = request.timeoutMs ?? this.defaultTimeoutMs;

    let activeProvider: AiProviderName;
    let activeModel: string;
    let fallbackUsed = false;
    let fallbackReason: GatewayFallbackReason | undefined;
    let retryAfterMs: number | undefined;
    let supportsResponseFormat = true;
    let rawText: string;

    if (openRouterKey) {
      // OpenRouter-First primary hub whenever OPENROUTER_API_KEY is configured.
      activeProvider = 'openrouter';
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
      fallbackUsed = result.fallbackUsed;
      fallbackReason = result.fallbackReason;
    } else {
      // Optional legacy Groq fallback ONLY when OPENROUTER_API_KEY is absent.
      activeProvider = 'groq';
      activeModel = resolvedGroqModel;

      const groqResult = await this.executeLegacyGroq({
        apiKey: groqKey!,
        model: activeModel,
        messages: preparedMessages,
        wireMaxTokens,
        temperature: request.temperature,
        timeoutMs,
        useResponseFormat: true,
        onRetryAfter: (ms) => {
          retryAfterMs = ms;
        },
      });
      rawText = groqResult.rawText;
      supportsResponseFormat = groqResult.supportsResponseFormat;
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
          this.recordModelSuccess('groq', activeModel);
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

    const latencyMs = Math.max(0, this.nowImpl() - startMs);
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

  private async executeLegacyGroq(params: {
    apiKey: string;
    model: string;
    messages: GatewayChatMessage[];
    wireMaxTokens: number;
    temperature?: number;
    timeoutMs: number;
    useResponseFormat: boolean;
    onRetryAfter?: (retryAfterMs: number) => void;
  }): Promise<ProviderAttemptResult> {
    if (this.isModelCoolingDown('groq', params.model)) {
      const reason = this.modelCooldownReason.get(circuitKey('groq', params.model));
      if (reason === 'HTTP_429') {
        throw new AiGatewayError('AI_QUOTA_EXCEEDED', 'AI_QUOTA_EXCEEDED', {
          status: 429,
          provider: 'groq',
        });
      }
      throw new AiGatewayError(
        'AI_UPSTREAM_ERROR',
        `AI_UPSTREAM_ERROR (groq): model ${params.model} is in circuit-breaker cooldown`,
        { status: 503, provider: 'groq' },
      );
    }

    try {
      const result = await this.callProviderChatCompletion({
        provider: 'groq',
        apiKey: params.apiKey,
        model: params.model,
        messages: params.messages,
        wireMaxTokens: params.wireMaxTokens,
        temperature: params.temperature,
        timeoutMs: params.timeoutMs,
        useResponseFormat: params.useResponseFormat,
      });
      this.recordModelSuccess('groq', params.model);
      return result;
    } catch (err) {
      if (err instanceof AiGatewayError && err.code === 'AI_NON_FREE_MODEL_BLOCKED') {
        throw err;
      }

      if (err instanceof ProviderHttpError && err.status === 429) {
        const parsedRetryAfter = err.retryAfterMs;
        if (parsedRetryAfter !== null) {
          params.onRetryAfter?.(parsedRetryAfter);
        }
        if (parsedRetryAfter !== null && parsedRetryAfter <= this.maxRetryAfterWaitMs) {
          if (parsedRetryAfter > 0) {
            await this.sleepImpl(parsedRetryAfter);
          }
          try {
            const retryResult = await this.callProviderChatCompletion({
              provider: 'groq',
              apiKey: params.apiKey,
              model: params.model,
              messages: params.messages,
              wireMaxTokens: params.wireMaxTokens,
              temperature: params.temperature,
              timeoutMs: params.timeoutMs,
              useResponseFormat: params.useResponseFormat,
            });
            this.recordModelSuccess('groq', params.model);
            return retryResult;
          } catch (retryErr) {
            if (retryErr instanceof ProviderHttpError && retryErr.status === 429) {
              this.recordModel429('groq', params.model, retryErr.retryAfterMs);
              throw new AiGatewayError('AI_QUOTA_EXCEEDED', 'AI_QUOTA_EXCEEDED', {
                status: 429,
                provider: 'groq',
              });
            }
            if (retryErr instanceof ProviderHttpError && retryErr.status >= 500 && retryErr.status < 600) {
              this.recordModel5xx('groq', params.model);
            }
            throw this.toGatewayError(retryErr, 'groq');
          }
        }
        this.recordModel429('groq', params.model, parsedRetryAfter);
        throw new AiGatewayError('AI_QUOTA_EXCEEDED', 'AI_QUOTA_EXCEEDED', {
          status: 429,
          provider: 'groq',
        });
      }

      if (err instanceof ProviderHttpError && err.status >= 500 && err.status < 600) {
        this.recordModel5xx('groq', params.model);
      }

      throw this.toGatewayError(err, 'groq');
    }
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
    let fallbackReason: GatewayFallbackReason | undefined;

    for (let i = 0; i < params.models.length; i += 1) {
      const model = params.models[i]!;
      const hasNextModel = i < params.models.length - 1;

      if (this.isModelCoolingDown('openrouter', model)) {
        const cooldownReason = this.modelCooldownReason.get(circuitKey('openrouter', model));
        if (cooldownReason === 'HTTP_429') {
          saw429 = true;
        }
        fallbackReason = fallbackReason ?? 'CIRCUIT_BREAKER_SKIP';
        continue;
      }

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
        this.recordModelSuccess('openrouter', model);
        return {
          ...result,
          model,
          fallbackUsed: i > 0,
          ...(i > 0 ? { fallbackReason: fallbackReason ?? 'OPENROUTER_MODEL_FALLBACK' } : {}),
        };
      } catch (err) {
        if (err instanceof AiGatewayError && err.code === 'AI_NON_FREE_MODEL_BLOCKED') {
          throw err;
        }
        lastError = err;

        if (err instanceof ProviderEmptyResponseError) {
          fallbackReason = 'OPENROUTER_MODEL_FALLBACK';
          if (hasNextModel) {
            continue;
          }
          throw this.toGatewayError(err, 'openrouter');
        }

        if (err instanceof AiGatewayError && err.code === 'AI_TIMEOUT') {
          fallbackReason = 'OPENROUTER_MODEL_FALLBACK';
          if (hasNextModel) {
            continue;
          }
          throw err;
        }

        if (err instanceof ProviderHttpError) {
          if (err.status === 429) {
            saw429 = true;
            fallbackReason = 'HTTP_429';
            if (err.retryAfterMs !== null) {
              params.onRetryAfter?.(err.retryAfterMs);
            }
            this.recordModel429('openrouter', model, err.retryAfterMs);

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
                this.recordModelSuccess('openrouter', model);
                return {
                  ...retryResult,
                  model,
                  fallbackUsed: i > 0,
                  ...(i > 0 ? { fallbackReason } : {}),
                };
              } catch (retryErr) {
                lastError = retryErr;
                if (retryErr instanceof ProviderHttpError && retryErr.status === 429) {
                  this.recordModel429('openrouter', model, retryErr.retryAfterMs);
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

          if (err.status >= 500 && err.status < 600) {
            this.recordModel5xx('openrouter', model);
            fallbackReason = 'HTTP_5XX';
            if (hasNextModel) {
              continue;
            }
          }

          if (err.status === 404 && hasNextModel) {
            fallbackReason = 'OPENROUTER_MODEL_FALLBACK';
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
    if (lastError === undefined) {
      throw new AiGatewayError(
        'AI_UPSTREAM_ERROR',
        'AI_UPSTREAM_ERROR (openrouter): all configured models are currently in circuit-breaker cooldown',
        { status: 503, provider: 'openrouter' },
      );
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
    if (this.isFreeOnlyEnforced()) {
      assertFreeModelForProvider(params.provider, params.model);
    }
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
          const retryAfterMs = parseRetryAfterMs(err.headers?.get?.('retry-after'), this.nowImpl());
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
