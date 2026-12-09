import {
  type CanonicalVideo,
  type CandidateVideoInput,
  type DifficultyLevel,
  scoreDurationDEC004,
  type SearchQuerySpec,
  shouldTriggerArabicFallbackDEC011,
  type SourceAnalysis,
} from '../../src/shared/contracts.ts';
import {
  buildEnglishShortQueries,
  buildHybridArabicShortQueries,
  detectArabicVideoSignals,
  type LanguagePreferenceMode,
  passesInterestLanguageGate,
} from '../../src/shared/recommendation/index.ts';
import {
  detectIsVerticalVideo,
  resolveVideoIsVertical,
} from '../../src/shared/video-orientation.ts';
import {
  buildQueryCacheKey,
  buildSubTopicCacheKey,
  buildTargetedSubTopicQueries,
  calculateRelevanceScore,
  computeNormalizedConceptKey,
  evaluateHardGates,
  resolveTargetedFallbackCacheKeys,
  type SubTopicUnit,
  type TargetLanguage,
  type UnitRetrievalStatus,
  type VideoCandidateForScoring,
  WHITELISTED_EDUCATIONAL_CHANNELS,
} from '../../src/shared/sequential-curation.ts';
import { EduScrollStore, store } from '../store.ts';
import {
  logPipelineEvent,
  logStructured,
  type PipelineStageName,
  redactSensitiveText,
  sha256Hex,
} from './shared.ts';

import {
  zeroCostYouTubeEngine,
  type ZeroCostYouTubeEngineLike,
} from './zero-cost-youtube/index.ts';

export type RetrievalStatus = Exclude<UnitRetrievalStatus, 'SEARCHING'>;

export type YouTubeDiscoveryMode = 'zero_cost_first' | 'api_first' | 'zero_cost_only';

export function parseYouTubeDiscoveryMode(
  raw?: string | null,
): YouTubeDiscoveryMode {
  const normalized = (raw ?? '').trim().toLowerCase();
  if (normalized === 'api_first') return 'api_first';
  if (normalized === 'zero_cost_only') return 'zero_cost_only';
  return 'zero_cost_first';
}

export interface DiscoveryObservabilityContext {
  jobId?: string;
  documentId?: string;
  pageNumber?: number;
  unitId?: string;
  stage?: PipelineStageName;
}

export interface InterestPreferenceCacheContext {
  languageMode?: LanguagePreferenceMode;
  specialization?: string;
  difficulty?: DifficultyLevel | 'ANY';
  maxDurationSeconds?: number;
}

/**
 * Deterministic cache-key suffix embedding the learner's preference tuple
 * `(language, specialization, difficulty, duration)` so changing any setting
 * immediately produces a clean cache miss without colliding with prior feeds.
 */
export function buildPreferenceDiscoveryCacheSuffix(
  ctx?: InterestPreferenceCacheContext,
): string {
  if (!ctx) return '';
  const lang = (ctx.languageMode ?? 'both').trim().toLowerCase();
  const spec = (ctx.specialization ?? 'general')
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_');
  const diff = (ctx.difficulty ?? 'ANY').trim().toUpperCase();
  const dur =
    typeof ctx.maxDurationSeconds === 'number' && Number.isFinite(ctx.maxDurationSeconds)
      ? Math.max(15, Math.round(ctx.maxDurationSeconds))
      : 120;
  return `:pref:lang=${lang}:spec=${spec || 'general'}:diff=${diff}:dur=${dur}`;
}

export interface YouTubeAdapterOptions {
  maxConcurrentRequests?: number;
  minRequestIntervalMs?: number;
  requestTimeoutMs?: number;
  maxTransientRetries?: number;
  retryBaseDelayMs?: number;
  maxCandidatesPerSubTopic?: number;
  earlyStopRelevanceThreshold?: number;
  cacheTtlMs?: number;
  emptyResultCacheTtlMs?: number;
  fetchImpl?: typeof fetch;
  discoveryMode?: YouTubeDiscoveryMode;
  zeroCostEngine?: ZeroCostYouTubeEngineLike | null;
}

export interface DiscoveryResult {
  providerConfigured: boolean;
  candidates: CandidateVideoInput[];
  fallbackTriggered: boolean;
  quotaMode: 'NORMAL' | 'CONSERVATION' | 'CACHE_ONLY' | 'PROVIDER_UNCONFIGURED';
  usedUnits: number;
  dailyLimit: number;
}

export interface DiscoveryMoreResult {
  providerConfigured: boolean;
  candidates: CandidateVideoInput[];
  quotaMode: 'NORMAL' | 'CONSERVATION' | 'CACHE_ONLY' | 'PROVIDER_UNCONFIGURED';
  usedUnits: number;
  dailyLimit: number;
  hasMore: boolean;
  nextPage: number;
}

const YOUTUBE_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const MAX_EXPANSION_PAGES = 6;
const DEFAULT_MAX_CONCURRENT_REQUESTS = 2;
const DEFAULT_MIN_REQUEST_INTERVAL_MS = 100;
const DEFAULT_REQUEST_TIMEOUT_MS = 8000;
const DEFAULT_MAX_TRANSIENT_RETRIES = 2;
const DEFAULT_RETRY_BASE_DELAY_MS = 350;
const DEFAULT_MAX_CANDIDATES_PER_SUBTOPIC = 6;
const DEFAULT_EARLY_STOP_RELEVANCE_THRESHOLD = 85;
const DEFAULT_CACHE_TTL_MS = 24 * 3600 * 1000;
const DEFAULT_EMPTY_CACHE_TTL_MS = 2 * 3600 * 1000;
const INVALID_UPLOAD_STATUSES = new Set(['deleted', 'rejected', 'failed']);

/**
 * Lightweight concurrency semaphore + request spacing throttle to protect YouTube rate limits.
 */
class AsyncConcurrencyLimiter {
  private active = 0;
  private lastDispatchAt = 0;
  private readonly queue: Array<() => void> = [];
  private readonly maxConcurrent: number;
  private readonly minIntervalMs: number;

  constructor(maxConcurrent: number, minIntervalMs: number) {
    this.maxConcurrent = maxConcurrent;
    this.minIntervalMs = minIntervalMs;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      if (this.minIntervalMs > 0) {
        const now = Date.now();
        const waitMs = Math.max(0, this.lastDispatchAt + this.minIntervalMs - now);
        this.lastDispatchAt = now + waitMs;
        if (waitMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, waitMs));
        }
      }
      return await fn();
    } finally {
      this.release();
    }
  }

  private acquire(): Promise<void> {
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.queue.push(() => {
        this.active += 1;
        resolve();
      });
    });
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.queue.shift();
    if (next) next();
  }
}

export interface ConfiguredYouTubeKey {
  key: string;
  slot: string;
  index: number;
  fingerprint: string;
}

export type YouTubeFetchErrorKind =
  | 'QUOTA_EXHAUSTED'
  | 'API_NOT_ENABLED'
  | 'KEY_INVALID'
  | 'KEY_RESTRICTED'
  | 'KEY_REJECTED'
  | 'NETWORK_ERROR'
  | 'API_ERROR'
  | 'PROVIDER_UNCONFIGURED';

/**
 * Parses configured YouTube Data API v3 keys from environment variables in priority order:
 * YOUTUBE_API_KEY, YOUTUBE_API_KEY_2, YOUTUBE_API_KEY_3, and optional comma-separated YOUTUBE_API_KEYS.
 * Deduplicates identical keys while preserving priority order.
 */
export function parseConfiguredYouTubeApiKeys(
  env: Record<string, string | undefined> = process.env,
): ConfiguredYouTubeKey[] {
  const rawKeys: string[] = [];
  const pushIfValid = (value?: string) => {
    const trimmed = (value ?? '').trim();
    if (trimmed) rawKeys.push(trimmed);
  };

  pushIfValid(env.YOUTUBE_API_KEY);
  pushIfValid(env.YOUTUBE_API_KEY_2);
  pushIfValid(env.YOUTUBE_API_KEY_3);

  if (env.YOUTUBE_API_KEYS) {
    for (const part of env.YOUTUBE_API_KEYS.split(',')) {
      pushIfValid(part);
    }
  }

  const deduped: ConfiguredYouTubeKey[] = [];
  const seen = new Set<string>();
  for (const key of rawKeys) {
    if (seen.has(key)) continue;
    seen.add(key);
    const index = deduped.length;
    deduped.push({
      key,
      index,
      slot: EduScrollStore.getYouTubeProviderSlot(index),
      fingerprint: sha256Hex(key).slice(0, 12),
    });
  }
  return deduped;
}

/**
 * Classifies a non-2xx YouTube Data API v3 HTTP response into an actionable,
 * non-secret diagnostic category (quota exhausted, API disabled in GCP, invalid key,
 * referrer/IP restriction, or transient/other API error).
 */
export function classifyYouTubeHttpError(
  status: number,
  bodyText: string,
): { errorKind: YouTubeFetchErrorKind; errorReason?: string; errorDetail?: string } {
  let parsedReason = '';
  let parsedDetailReason = '';
  let parsedMessage = '';

  try {
    const parsed = JSON.parse(bodyText) as {
      error?: {
        message?: string;
        status?: string;
        errors?: Array<{ reason?: string; message?: string }>;
        details?: Array<{ reason?: string }>;
      };
    };
    parsedReason = parsed?.error?.errors?.[0]?.reason ?? '';
    parsedDetailReason = parsed?.error?.details?.[0]?.reason ?? '';
    parsedMessage = parsed?.error?.message ?? parsed?.error?.errors?.[0]?.message ?? '';
  } catch {
    // Non-JSON response body
  }

  const combined = `${parsedReason} ${parsedDetailReason} ${parsedMessage} ${bodyText}`;
  const safeDetail = parsedMessage ? redactSensitiveText(parsedMessage, 160) : undefined;

  if (
    status === 429 ||
    (status === 403 &&
      /quotaExceeded|dailyLimitExceeded|rateLimitExceeded|userRateLimitExceeded/i.test(combined))
  ) {
    return {
      errorKind: 'QUOTA_EXHAUSTED',
      errorReason: parsedReason || 'quotaExceeded',
      errorDetail: safeDetail,
    };
  }

  if (
    /accessNotConfigured|SERVICE_DISABLED|YouTube Data API v3 has not been used|api.*is disabled/i.test(
      combined,
    )
  ) {
    return {
      errorKind: 'API_NOT_ENABLED',
      errorReason: parsedDetailReason || parsedReason || 'accessNotConfigured',
      errorDetail: safeDetail,
    };
  }

  if (
    /ipRefererBlocked|API_KEY_HTTP_REFERRER_BLOCKED|API_KEY_IP_ADDRESS_BLOCKED|API_KEY_SERVICE_BLOCKED|API_KEY_ANDROID_APP_BLOCKED|API_KEY_IOS_APP_BLOCKED|referer.*blocked|requests from referer/i.test(
      combined,
    )
  ) {
    return {
      errorKind: 'KEY_RESTRICTED',
      errorReason: parsedDetailReason || parsedReason || 'ipRefererBlocked',
      errorDetail: safeDetail,
    };
  }

  if (
    /keyInvalid|API_KEY_INVALID|keyExpired|API key not valid|API key expired/i.test(combined) ||
    status === 401
  ) {
    return {
      errorKind: 'KEY_INVALID',
      errorReason: parsedDetailReason || parsedReason || 'keyInvalid',
      errorDetail: safeDetail,
    };
  }

  if (status === 403) {
    return {
      errorKind: 'KEY_RESTRICTED',
      errorReason: parsedDetailReason || parsedReason || 'forbidden',
      errorDetail: safeDetail,
    };
  }

  return {
    errorKind: 'API_ERROR',
    errorReason: parsedReason || `http_${status}`,
    errorDetail: safeDetail,
  };
}

function isQuotaExceededResponse(status: number, bodyText: string): boolean {
  return classifyYouTubeHttpError(status, bodyText).errorKind === 'QUOTA_EXHAUSTED';
}

/**
 * Detects whether a YouTube candidate is likely a vertical Short / Reel.
 */
export function isLikelyVerticalShort(
  video: Pick<CanonicalVideo, 'title' | 'description' | 'durationSeconds'>,
): boolean {
  const combined = `${video.title} ${video.description}`.toLowerCase();
  if (/#shorts?\b|#ريلز|\byoutube shorts\b/i.test(combined)) {
    return true;
  }
  return video.durationSeconds > 0 && video.durationSeconds <= 65;
}

/**
 * Builds a Shorts-focused query variant to pull vertical full-screen educational Shorts.
 */
export function buildShortsQuery(spec: SearchQuerySpec): SearchQuerySpec {
  const trimmed = spec.query.replace(/\s+/g, ' ').trim();
  if (/#shorts?\b|\bshorts\b/i.test(trimmed)) {
    return { ...spec, query: trimmed };
  }
  return {
    ...spec,
    query: `${trimmed} #shorts`,
  };
}

/**
 * Parses ISO-8601 YouTube duration (e.g., PT4M13S, PT58S, PT1H2M, P1DT2H) into seconds.
 * Returns 0 for empty, malformed, zero, or negative inputs.
 */
export function parseIso8601Duration(iso: string): number {
  if (typeof iso !== 'string') return 0;
  const trimmed = iso.trim();
  if (!trimmed) return 0;
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(trimmed);
  if (!match) return 0;
  if (!match[1] && !match[2] && !match[3] && !match[4]) return 0;
  const days = Number(match[1] ?? 0);
  const hours = Number(match[2] ?? 0);
  const mins = Number(match[3] ?? 0);
  const secs = Number(match[4] ?? 0);
  const total = days * 86400 + hours * 3600 + mins * 60 + secs;
  return Number.isFinite(total) && total > 0 ? total : 0;
}

function normalizeQueryCacheKey(
  query: string,
  language: TargetLanguage,
  pageToken?: string,
  shortDurationOnly?: boolean,
  maxDurationSeconds?: number,
): string {
  return buildQueryCacheKey({
    query,
    language,
    pageToken,
    shortDurationOnly,
    maxDurationSeconds,
  });
}

function isTransientHttpStatus(status: number): boolean {
  return status === 408 || status === 500 || status === 502 || status === 503 || status === 504;
}

function sanitizeNetworkError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'unknown');
  return redactSensitiveText(raw, 140);
}

/**
 * Orders sub-topic queries to prioritize exact technical concepts (keywordsEnglish / title)
 * over broader fallback phrasings so strong matches are found on Query 1.
 */
export function prioritizeSubTopicQueries(
  subTopic: SubTopicUnit,
  queries: string[],
): string[] {
  const exactTerms = [
    ...subTopic.keywordsEnglish,
    subTopic.title,
    ...subTopic.keywordsPrimary.slice(0, 2),
  ]
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length >= 3);

  const scoreQuery = (q: string): number => {
    const lower = q.toLowerCase();
    let score = 0;
    if (subTopic.keywordsEnglish.some((kw) => kw.trim().length >= 3 && lower.includes(kw.trim().toLowerCase()))) {
      score += 4;
    }
    if (lower.includes(subTopic.title.trim().toLowerCase())) {
      score += 3;
    }
    for (const term of exactTerms) {
      if (lower.includes(term)) score += 1;
    }
    if (/#shorts|in 100 seconds|في دقيقة|شرح قصير|explained simply/i.test(lower)) {
      score += 1;
    }
    return score;
  };

  return [...queries]
    .map((q, idx) => ({ q, idx, priority: scoreQuery(q) }))
    .sort((a, b) => (b.priority !== a.priority ? b.priority - a.priority : a.idx - b.idx))
    .map((item) => item.q);
}

/**
 * Generates deterministic, source-centric expansion queries for infinite-scroll pagination
 * across concepts and subtopics, prioritizing short vertical educational Shorts (DEC-006).
 */
export function buildExpansionQueries(
  analysis: SourceAnalysis,
  page: number,
  conceptFilter?: string,
): SearchQuerySpec[] {
  const safePage = Math.max(1, Math.floor(page));
  const targetLang: 'en' | 'ar' = analysis.language === 'ar' ? 'ar' : 'en';
  const modifiersEn = [
    '#shorts explained',
    'short animation',
    '#shorts tutorial',
    'quick summary',
    '#shorts examples',
    'explained',
  ];
  const modifiersAr = [
    '#shorts شرح مبسط',
    'شرح سريع',
    '#shorts درس تعليمي',
    'ملخص سريع',
    '#shorts توضيح',
    'شرح',
  ];
  const modifiers = targetLang === 'ar' ? modifiersAr : modifiersEn;

  const queries: SearchQuerySpec[] = [];
  const seen = new Set<string>();

  const pushUnique = (query: string, language: 'en' | 'ar', conceptTarget: string) => {
    const cleaned = query.replace(/\s+/g, ' ').trim();
    const key = `${language}:${cleaned.toLowerCase()}`;
    if (!cleaned || seen.has(key)) return;
    seen.add(key);
    queries.push({ query: cleaned, language, conceptTarget });
  };

  if (conceptFilter?.trim()) {
    const concept = conceptFilter.trim();
    const modA = modifiers[(safePage - 1) % modifiers.length];
    const modB = modifiers[safePage % modifiers.length];
    pushUnique(`${concept} ${analysis.topic} ${modA}`, targetLang, concept);
    pushUnique(`${concept} ${modB}`, targetLang, concept);
    return queries;
  }

  const conceptPool = Array.from(
    new Set([...analysis.concepts, ...analysis.subtopics].map((c) => c.trim()).filter(Boolean)),
  );

  if (conceptPool.length === 0) {
    const mod = modifiers[(safePage - 1) % modifiers.length];
    pushUnique(`${analysis.topic} ${mod}`, targetLang, analysis.topic);
    return queries;
  }

  const startIdx = ((safePage - 1) * 2) % conceptPool.length;
  for (let offset = 0; offset < Math.min(2, conceptPool.length); offset++) {
    const concept = conceptPool[(startIdx + offset) % conceptPool.length];
    const mod = modifiers[(safePage - 1 + offset) % modifiers.length];
    const alreadyContainsTopic = concept.toLowerCase().includes(analysis.topic.toLowerCase());
    const queryText = alreadyContainsTopic
      ? `${concept} ${mod}`
      : `${analysis.topic} ${concept} ${mod}`;
    pushUnique(queryText, targetLang, concept);
  }

  if (analysis.language === 'ar' && queries.length < 2) {
    const fallbackConcept = conceptPool[startIdx] ?? analysis.topic;
    pushUnique(`${fallbackConcept} #shorts explained`, 'en', fallbackConcept);
  }

  return queries;
}

export class YouTubeDataApiAdapter {
  private static readonly MAX_NEXT_PAGE_TOKENS = 2_000;
  private readonly nextPageTokens = new Map<string, string>();

  private setNextPageToken(key: string, token: string): void {
    if (this.nextPageTokens.has(key)) {
      this.nextPageTokens.delete(key);
    }
    this.nextPageTokens.set(key, token);
    if (this.nextPageTokens.size > YouTubeDataApiAdapter.MAX_NEXT_PAGE_TOKENS) {
      const oldestKey = this.nextPageTokens.keys().next().value;
      if (typeof oldestKey === 'string') {
        this.nextPageTokens.delete(oldestKey);
      }
    }
  }
  private readonly dbStore: EduScrollStore;
  private readonly keyLoader: () => ConfiguredYouTubeKey[];
  private readonly limiter: AsyncConcurrencyLimiter;
  private readonly requestTimeoutMs: number;
  private readonly maxTransientRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly maxCandidatesPerSubTopic: number;
  private readonly earlyStopRelevanceThreshold: number;
  private readonly cacheTtlMs: number;
  private readonly emptyResultCacheTtlMs: number;
  private readonly customFetch?: typeof fetch;
  private readonly configuredDiscoveryMode?: YouTubeDiscoveryMode;
  private readonly zeroCostEngine: ZeroCostYouTubeEngineLike | null;

  constructor(
    dbStore: EduScrollStore = store,
    keyLoader: () => ConfiguredYouTubeKey[] = () => parseConfiguredYouTubeApiKeys(process.env),
    options: YouTubeAdapterOptions = {},
  ) {
    this.dbStore = dbStore;
    this.keyLoader = keyLoader;
    this.limiter = new AsyncConcurrencyLimiter(
      Math.max(1, Math.min(6, Math.floor(options.maxConcurrentRequests ?? DEFAULT_MAX_CONCURRENT_REQUESTS))),
      Math.max(0, Math.floor(options.minRequestIntervalMs ?? DEFAULT_MIN_REQUEST_INTERVAL_MS)),
    );
    this.requestTimeoutMs = Math.max(50, Math.floor(options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS));
    this.maxTransientRetries = Math.max(0, Math.min(4, Math.floor(options.maxTransientRetries ?? DEFAULT_MAX_TRANSIENT_RETRIES)));
    this.retryBaseDelayMs = Math.max(0, Math.floor(options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS));
    this.maxCandidatesPerSubTopic = Math.max(
      1,
      Math.min(15, Math.floor(options.maxCandidatesPerSubTopic ?? DEFAULT_MAX_CANDIDATES_PER_SUBTOPIC)),
    );
    this.earlyStopRelevanceThreshold = Math.max(
      70,
      Math.min(100, Math.floor(options.earlyStopRelevanceThreshold ?? DEFAULT_EARLY_STOP_RELEVANCE_THRESHOLD)),
    );
    this.cacheTtlMs = Math.max(60_000, Math.floor(options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS));
    this.emptyResultCacheTtlMs = Math.max(
      60_000,
      Math.floor(options.emptyResultCacheTtlMs ?? DEFAULT_EMPTY_CACHE_TTL_MS),
    );
    this.customFetch = options.fetchImpl;
    this.configuredDiscoveryMode = options.discoveryMode;
    // Preserve deterministic offline behavior when unit tests inject a custom official-API fetchImpl
    // without explicitly passing a zeroCostEngine or discoveryMode.
    if (options.zeroCostEngine !== undefined) {
      this.zeroCostEngine = options.zeroCostEngine;
    } else if (options.fetchImpl && !options.discoveryMode) {
      this.zeroCostEngine = null;
    } else {
      this.zeroCostEngine = zeroCostYouTubeEngine;
    }
  }

  private performFetch(input: string, init?: RequestInit): Promise<Response> {
    const fn = this.customFetch ?? globalThis.fetch;
    return fn(input, init);
  }

  getDiscoveryMode(): YouTubeDiscoveryMode {
    return (
      this.configuredDiscoveryMode ??
      parseYouTubeDiscoveryMode(process.env.YOUTUBE_DISCOVERY_MODE)
    );
  }

  isZeroCostEnabled(): boolean {
    return this.zeroCostEngine !== null;
  }

  isConfigured(): boolean {
    if (this.isZeroCostEnabled()) {
      return true;
    }
    return this.hasConfiguredKeys();
  }

  getConfiguredKeys(): ConfiguredYouTubeKey[] {
    return this.keyLoader();
  }

  getConfiguredKeysSignature(): string {
    const keySig = this.getConfiguredKeys()
      .map((k) => `${k.slot}:${k.fingerprint}`)
      .join('|');
    if (keySig) return keySig;
    return this.isZeroCostEnabled() ? `zero-cost:${this.getDiscoveryMode()}` : '';
  }

  private syncKeysWithQuotaLedger(keys: ConfiguredYouTubeKey[], dateKey?: string): boolean {
    let anyRotated = false;
    for (const candidate of keys) {
      if (!candidate.fingerprint) continue;
      const sync = this.dbStore.syncQuotaKeyFingerprint(
        candidate.slot,
        candidate.fingerprint,
        dateKey,
      );
      if (sync.rotated) {
        anyRotated = true;
      }
    }
    return anyRotated;
  }

  hasConfiguredKeys(): boolean {
    return this.getConfiguredKeys().length > 0;
  }

  private getOfficialApiQuotaStatus(dateKey?: string): {
    hasKeys: boolean;
    mode: 'NORMAL' | 'CONSERVATION' | 'CACHE_ONLY' | 'PROVIDER_UNCONFIGURED';
    usedUnits: number;
    dailyLimit: number;
    keyCount: number;
  } {
    const keys = this.getConfiguredKeys();
    if (keys.length === 0) {
      const fallback = this.dbStore.getQuotaCircuitMode(dateKey);
      return {
        hasKeys: false,
        mode: 'PROVIDER_UNCONFIGURED',
        usedUnits: fallback.usedUnits,
        dailyLimit: fallback.dailyLimit,
        keyCount: 0,
      };
    }
    this.syncKeysWithQuotaLedger(keys, dateKey);
    const agg = this.dbStore.getAggregateQuotaCircuitMode(keys.length, dateKey);
    return {
      hasKeys: true,
      mode: agg.mode,
      usedUnits: agg.usedUnits,
      dailyLimit: agg.dailyLimit,
      keyCount: keys.length,
    };
  }

  getAggregateQuotaStatus(dateKey?: string): {
    providerConfigured: boolean;
    mode: 'NORMAL' | 'CONSERVATION' | 'CACHE_ONLY' | 'PROVIDER_UNCONFIGURED';
    usedUnits: number;
    dailyLimit: number;
    keyCount: number;
  } {
    const official = this.getOfficialApiQuotaStatus(dateKey);
    if (this.isZeroCostEnabled()) {
      // Zero-cost engine is active -> YouTube discovery remains available even without official keys
      // or when official Data API v3 keys hit daily quota limits.
      return {
        providerConfigured: true,
        mode: 'NORMAL',
        usedUnits: official.usedUnits,
        dailyLimit: official.dailyLimit,
        keyCount: official.keyCount,
      };
    }

    if (!official.hasKeys) {
      return {
        providerConfigured: false,
        mode: 'PROVIDER_UNCONFIGURED',
        usedUnits: official.usedUnits,
        dailyLimit: official.dailyLimit,
        keyCount: 0,
      };
    }

    return {
      providerConfigured: true,
      mode: official.mode,
      usedUnits: official.usedUnits,
      dailyLimit: official.dailyLimit,
      keyCount: official.keyCount,
    };
  }

  /**
   * Executes a YouTube Data API v3 GET request across the configured key pool with:
   * - concurrency & request-spacing throttling,
   * - per-request timeout,
   * - bounded exponential backoff for transient 5xx / network errors,
   * - automatic quota failover across keys on HTTP 403 quotaExceeded / 429.
   */
  async fetchWithKeyFailover(
    buildUrl: (apiKey: string) => URL,
    unitCost: number,
    operation: 'search' | 'videos',
    observability?: DiscoveryObservabilityContext & { language?: string },
  ): Promise<{
    ok: boolean;
    status: number;
    json: unknown;
    slot: string | null;
    errorKind?: YouTubeFetchErrorKind;
    errorReason?: string;
    errorDetail?: string;
  }> {
    const keys = this.getConfiguredKeys();
    if (keys.length === 0) {
      return { ok: false, status: 0, json: null, slot: null, errorKind: 'PROVIDER_UNCONFIGURED' };
    }

    this.syncKeysWithQuotaLedger(keys);

    const stage: PipelineStageName = observability?.stage ?? 'DISCOVERING';
    let sawQuotaExhausted = false;
    let sawNetworkError = false;
    let sawApiError = false;
    let specificKeyErrorKind: 'API_NOT_ENABLED' | 'KEY_INVALID' | 'KEY_RESTRICTED' | null = null;
    let lastErrorReason: string | undefined;
    let lastErrorDetail: string | undefined;
    let lastStatus = 0;

    for (const candidate of keys) {
      const slotQuota = this.dbStore.getQuotaCircuitMode(undefined, candidate.slot);
      if (slotQuota.mode === 'CACHE_ONLY') {
        sawQuotaExhausted = true;
        continue;
      }

      const url = buildUrl(candidate.key);
      let switchedKey = false;

      for (let attempt = 0; attempt <= this.maxTransientRetries; attempt++) {
        let res: Response;
        try {
          res = await this.limiter.run(() =>
            this.performFetch(url.toString(), { signal: AbortSignal.timeout(this.requestTimeoutMs) }),
          );
        } catch (err) {
          sawNetworkError = true;
          lastErrorDetail = sanitizeNetworkError(err);
          logPipelineEvent(
            'warn',
            `youtube.${operation}_network_error`,
            {
              stage,
              jobId: observability?.jobId,
              documentId: observability?.documentId,
              pageNumber: observability?.pageNumber,
              unitId: observability?.unitId,
              language: observability?.language,
              attempt,
              retryCount: attempt,
              failureCategory: 'NETWORK_ERROR',
            },
            {
              slot: candidate.slot,
              error: lastErrorDetail,
            },
          );
          if (attempt < this.maxTransientRetries) {
            const delayMs = this.retryBaseDelayMs * Math.pow(2, attempt);
            if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
            continue;
          }
          break;
        }

        lastStatus = res.status;

        if (res.ok) {
          this.dbStore.recordQuotaUsage(unitCost, undefined, candidate.slot);
          try {
            const json = await res.json();
            return { ok: true, status: res.status, json, slot: candidate.slot };
          } catch {
            sawApiError = true;
            logPipelineEvent(
              'warn',
              `youtube.${operation}_invalid_json`,
              {
                stage,
                jobId: observability?.jobId,
                documentId: observability?.documentId,
                pageNumber: observability?.pageNumber,
                unitId: observability?.unitId,
                language: observability?.language,
                attempt,
                retryCount: attempt,
                failureCategory: 'API_ERROR',
              },
              { slot: candidate.slot },
            );
            if (attempt < this.maxTransientRetries) {
              const delayMs = this.retryBaseDelayMs * Math.pow(2, attempt);
              if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
              continue;
            }
            return { ok: false, status: res.status, json: null, slot: candidate.slot, errorKind: 'API_ERROR' };
          }
        }

        const bodyText = await res.text().catch(() => '');
        const classified = classifyYouTubeHttpError(res.status, bodyText);
        if (classified.errorReason) lastErrorReason = classified.errorReason;
        if (classified.errorDetail) lastErrorDetail = classified.errorDetail;

        if (classified.errorKind === 'QUOTA_EXHAUSTED') {
          sawQuotaExhausted = true;
          this.dbStore.markQuotaExhausted(undefined, candidate.slot);
          logPipelineEvent(
            'warn',
            `youtube.${operation}_quota_failover`,
            {
              stage,
              jobId: observability?.jobId,
              documentId: observability?.documentId,
              pageNumber: observability?.pageNumber,
              unitId: observability?.unitId,
              language: observability?.language,
              attempt,
              failureCategory: 'QUOTA_EXHAUSTED',
            },
            {
              exhaustedSlot: candidate.slot,
              status: res.status,
              remainingKeys: keys.length - candidate.index - 1,
            },
          );
          switchedKey = true;
          break;
        }

        if (
          classified.errorKind === 'API_NOT_ENABLED' ||
          classified.errorKind === 'KEY_INVALID' ||
          classified.errorKind === 'KEY_RESTRICTED'
        ) {
          sawApiError = true;
          specificKeyErrorKind = classified.errorKind;
          logPipelineEvent(
            'warn',
            `youtube.${operation}_key_rejected_failover`,
            {
              stage,
              jobId: observability?.jobId,
              documentId: observability?.documentId,
              pageNumber: observability?.pageNumber,
              unitId: observability?.unitId,
              language: observability?.language,
              attempt,
              failureCategory: 'API_ERROR',
            },
            {
              slot: candidate.slot,
              status: res.status,
              classifiedKind: classified.errorKind,
              errorReason: classified.errorReason,
            },
          );
          switchedKey = true;
          break;
        }

        if (isTransientHttpStatus(res.status)) {
          sawApiError = true;
          logPipelineEvent(
            'warn',
            `youtube.${operation}_transient_error`,
            {
              stage,
              jobId: observability?.jobId,
              documentId: observability?.documentId,
              pageNumber: observability?.pageNumber,
              unitId: observability?.unitId,
              language: observability?.language,
              attempt,
              retryCount: attempt,
              failureCategory: 'API_ERROR',
            },
            {
              slot: candidate.slot,
              status: res.status,
            },
          );
          if (attempt < this.maxTransientRetries) {
            const delayMs = this.retryBaseDelayMs * Math.pow(2, attempt);
            if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
            continue;
          }
          return {
            ok: false,
            status: res.status,
            json: null,
            slot: candidate.slot,
            errorKind: 'API_ERROR',
            errorReason: lastErrorReason,
            errorDetail: lastErrorDetail,
          };
        }

        // Non-retryable 4xx client error (e.g., 400 bad request)
        sawApiError = true;
        this.dbStore.recordQuotaUsage(unitCost, undefined, candidate.slot);
        logPipelineEvent(
          'warn',
          `youtube.${operation}_failed`,
          {
            stage,
            jobId: observability?.jobId,
            documentId: observability?.documentId,
            pageNumber: observability?.pageNumber,
            unitId: observability?.unitId,
            language: observability?.language,
            attempt,
            failureCategory: 'API_ERROR',
          },
          {
            slot: candidate.slot,
            status: res.status,
            errorReason: classified.errorReason,
          },
        );
        return {
          ok: false,
          status: res.status,
          json: null,
          slot: candidate.slot,
          errorKind: classified.errorKind,
          errorReason: classified.errorReason,
          errorDetail: classified.errorDetail,
        };
      }

      if (!switchedKey && (sawNetworkError || sawApiError)) {
        // Transient network/API failure already exhausted retries; do not burn remaining keys unnecessarily
        break;
      }
    }

    if (specificKeyErrorKind) {
      return {
        ok: false,
        status: lastStatus || 403,
        json: null,
        slot: null,
        errorKind: specificKeyErrorKind,
        errorReason: lastErrorReason,
        errorDetail: lastErrorDetail,
      };
    }
    if (sawNetworkError && !sawQuotaExhausted) {
      return {
        ok: false,
        status: lastStatus,
        json: null,
        slot: null,
        errorKind: 'NETWORK_ERROR',
        errorDetail: lastErrorDetail,
      };
    }
    if (sawQuotaExhausted && !sawApiError) {
      return {
        ok: false,
        status: lastStatus || 403,
        json: null,
        slot: null,
        errorKind: 'QUOTA_EXHAUSTED',
        errorReason: lastErrorReason ?? 'quotaExceeded',
        errorDetail: lastErrorDetail,
      };
    }
    return {
      ok: false,
      status: lastStatus || 403,
      json: null,
      slot: null,
      errorKind: sawQuotaExhausted ? 'QUOTA_EXHAUSTED' : 'API_ERROR',
      errorReason: lastErrorReason,
      errorDetail: lastErrorDetail,
    };
  }

  private async runZeroCostSearchAndPersist(
    spec: {
      query: string;
      queries?: string[];
      language: TargetLanguage;
      languageMode?: LanguagePreferenceMode;
      conceptTarget: string;
      subConceptTitle?: string;
      searchableConceptEn?: string;
      technicalTerms?: string[];
      requiredContextAnchors?: string[];
      retryPass?: number;
      excludeVideoIds?: string[];
      strictVerticalShorts?: boolean;
    },
    cacheKey: string,
    shortDurationOnly: boolean,
    maxDurationSeconds?: number,
    observability?: DiscoveryObservabilityContext,
  ): Promise<{
    videos: CanonicalVideo[];
    status: 'ok' | 'empty' | 'blocked';
    source: 'innertube' | 'invidious' | 'none';
    tiersAttempted: number;
    winningTier?: number;
    errorReason?: string;
  }> {
    if (!this.zeroCostEngine) {
      return {
        videos: [],
        status: 'blocked',
        source: 'none',
        tiersAttempted: 0,
        errorReason: 'ZERO_COST_DISABLED',
      };
    }

    const strictVerticalShorts = Boolean(spec.strictVerticalShorts);
    const effectivePreferShorts = strictVerticalShorts ? true : shortDurationOnly;

    const rawResult = this.zeroCostEngine.searchWithEscalation
      ? await this.zeroCostEngine.searchWithEscalation(
          {
            query: spec.query,
            queries: spec.queries,
            subConceptTitle: spec.subConceptTitle ?? spec.conceptTarget,
            searchableConceptEn: spec.searchableConceptEn,
            technicalTerms: spec.technicalTerms,
            requiredContextAnchors: spec.requiredContextAnchors,
            language: spec.language,
            languageMode: spec.languageMode,
            limit: 12,
            preferShorts: effectivePreferShorts,
            strictShortsOnly: strictVerticalShorts,
            retryPass: spec.retryPass,
            excludeVideoIds: spec.excludeVideoIds,
          },
          {
            minDesiredResults: 3,
            excludeVideoIds: spec.excludeVideoIds,
            retryPass: spec.retryPass,
          },
        )
      : await this.zeroCostEngine.search({
          query: spec.query,
          language: spec.language,
          languageMode: spec.languageMode,
          limit: 12,
          preferShorts: effectivePreferShorts,
          strictShortsOnly: strictVerticalShorts,
        });

    const tiersAttempted = rawResult.tiersAttempted ?? 1;

    if (rawResult.status === 'blocked') {
      logPipelineEvent(
        'warn',
        'youtube.zero_cost_blocked',
        {
          stage: observability?.stage ?? 'DISCOVERING',
          jobId: observability?.jobId,
          documentId: observability?.documentId,
          pageNumber: observability?.pageNumber,
          unitId: observability?.unitId,
          language: spec.language,
          failureCategory: 'QUOTA_EXHAUSTED',
        },
        {
          reason: rawResult.errorReason ?? 'ZERO_COST_BLOCKED',
          tiersAttempted,
        },
      );
      return {
        videos: [],
        status: 'blocked',
        source: rawResult.source,
        tiersAttempted,
        errorReason: rawResult.errorReason ?? 'ZERO_COST_BLOCKED',
      };
    }

    const excludeSet =
      spec.excludeVideoIds && spec.excludeVideoIds.length > 0
        ? new Set(spec.excludeVideoIds.map((id) => id.trim()).filter(Boolean))
        : null;

    const persisted: CanonicalVideo[] = [];
    const seenIds = new Set<string>();

    for (const candidate of rawResult.videos) {
      const extId = candidate.externalVideoId.trim();
      if (!YOUTUBE_ID_REGEX.test(extId) || seenIds.has(extId)) continue;
      if (excludeSet?.has(extId)) continue;
      if (candidate.embeddable === false) continue;

      const rawTitle = candidate.title.trim();
      const rawChannel = candidate.channelTitle.trim();
      if (rawTitle.length < 2 || rawChannel.length < 1) continue;

      const durationSeconds = candidate.durationSeconds;
      if (typeof maxDurationSeconds === 'number') {
        if (
          !Number.isFinite(durationSeconds) ||
          durationSeconds < 10 ||
          durationSeconds > maxDurationSeconds
        ) {
          continue;
        }
      } else if (scoreDurationDEC004(durationSeconds) === null) {
        continue;
      }

      const externalUrl =
        candidate.externalUrl && /\/shorts\//i.test(candidate.externalUrl)
          ? candidate.externalUrl
          : `https://www.youtube.com/watch?v=${extId}`;
      const isVertical = detectIsVerticalVideo({
        urls: [externalUrl, candidate.externalUrl, candidate.embedUrl],
        title: rawTitle,
        width: candidate.width,
        height: candidate.height,
        explicitIsVertical: candidate.isVertical === true,
      });

      if (strictVerticalShorts && !isVertical) {
        continue;
      }

      // Persist every zero-cost video via store.upsertVideo to satisfy SQLite REFERENCES videos(id)
      const storedVideo = this.dbStore.upsertVideo({
        provider: 'YOUTUBE',
        externalVideoId: extId,
        title: rawTitle,
        description: (candidate.description ?? '').trim().slice(0, 600),
        channelId: candidate.channelId || 'unknown-channel',
        channelTitle: rawChannel,
        thumbnailUrl:
          candidate.thumbnailUrl && candidate.thumbnailUrl.startsWith('https://')
            ? candidate.thumbnailUrl
            : `https://i.ytimg.com/vi/${extId}/hqdefault.jpg`,
        durationSeconds,
        language: candidate.language ?? spec.language,
        publishedAt: candidate.publishedAt || new Date().toISOString(),
        viewCount: Math.max(0, Number(candidate.viewCount ?? 0) || 0),
        likeCount: Math.max(0, Number(candidate.likeCount ?? 0) || 0),
        defaultAudioLanguage: candidate.defaultAudioLanguage ?? null,
        ...(candidate.defaultLanguage ? { defaultLanguage: candidate.defaultLanguage } : {}),
        ...(candidate.tags && candidate.tags.length > 0 ? { tags: candidate.tags } : {}),
        embeddable: true,
        externalUrl,
        embedUrl: candidate.embedUrl ?? `https://www.youtube-nocookie.com/embed/${extId}`,
        isVertical,
        ...(candidate.width ? { width: candidate.width } : {}),
        ...(candidate.height ? { height: candidate.height } : {}),
        cachedAt: new Date().toISOString(),
      });

      if (strictVerticalShorts && !resolveVideoIsVertical(storedVideo)) {
        continue;
      }
      if (spec.languageMode && !passesInterestLanguageGate(storedVideo, spec.languageMode)) {
        continue;
      }

      seenIds.add(extId);
      persisted.push(storedVideo);
    }

    persisted.sort((a, b) => {
      const aVert = resolveVideoIsVertical(a) ? 1 : 0;
      const bVert = resolveVideoIsVertical(b) ? 1 : 0;
      if (bVert !== aVert) return bVert - aVert;
      return (isLikelyVerticalShort(b) ? 1 : 0) - (isLikelyVerticalShort(a) ? 1 : 0);
    });

    if (persisted.length > 0) {
      this.dbStore.setCachedDiscovery({
        cacheKey,
        normalizedQuery: spec.query,
        language: spec.language,
        videoIds: persisted.map((v) => v.id),
        ttlMs: this.cacheTtlMs,
      });

      logPipelineEvent(
        'info',
        'youtube.zero_cost_hit',
        {
          stage: observability?.stage ?? 'DISCOVERING',
          jobId: observability?.jobId,
          documentId: observability?.documentId,
          pageNumber: observability?.pageNumber,
          unitId: observability?.unitId,
          language: spec.language,
        },
        {
          source: rawResult.source,
          videoCount: persisted.length,
          tiersAttempted,
          winningTier: rawResult.winningTier,
        },
      );

      return {
        videos: persisted,
        status: 'ok',
        source: rawResult.source,
        tiersAttempted,
        winningTier: rawResult.winningTier,
      };
    }

    return {
      videos: [],
      status: 'empty',
      source: rawResult.source,
      tiersAttempted,
    };
  }

  private async runOfficialApiSearchAndHydrate(
    spec: {
      query: string;
      language: TargetLanguage;
      languageMode?: LanguagePreferenceMode;
      conceptTarget: string;
      publishedAfter?: string;
      preferRecent?: boolean;
      strictVerticalShorts?: boolean;
    },
    baseKey: string,
    cacheKey: string,
    pageToken?: string,
    shortDurationOnly: boolean = true,
    maxDurationSeconds?: number,
    observability?: DiscoveryObservabilityContext,
    cacheEmptyResult: boolean = true,
  ): Promise<{
    videos: CanonicalVideo[];
    nextPageToken?: string;
    fromCache: boolean;
    retrievalStatus: RetrievalStatus;
    errorKind?: YouTubeFetchErrorKind;
    errorDetail?: string;
    httpStatus?: number;
  }> {
    const strictVerticalShorts = Boolean(spec.strictVerticalShorts);
    const effectiveShortDurationOnly = strictVerticalShorts ? true : shortDurationOnly;
    const effectiveQuery = strictVerticalShorts
      ? buildShortsQuery({
          query: spec.query,
          language: spec.language === 'ar' ? 'ar' : 'en',
          conceptTarget: spec.conceptTarget,
        }).query
      : spec.query;

    const searchResult = await this.fetchWithKeyFailover(
      (apiKey) => {
        const searchUrl = new URL('https://www.googleapis.com/youtube/v3/search');
        searchUrl.searchParams.set('part', 'snippet');
        searchUrl.searchParams.set('type', 'video');
        searchUrl.searchParams.set('videoEmbeddable', 'true');
        if (effectiveShortDurationOnly) {
          searchUrl.searchParams.set('videoDuration', 'short');
        }
        searchUrl.searchParams.set('safeSearch', 'strict');
        searchUrl.searchParams.set('maxResults', '10');
        searchUrl.searchParams.set('relevanceLanguage', spec.language);
        searchUrl.searchParams.set('q', effectiveQuery);
        if (spec.publishedAfter) {
          searchUrl.searchParams.set('publishedAfter', spec.publishedAfter);
        }
        if (pageToken) {
          searchUrl.searchParams.set('pageToken', pageToken);
        }
        searchUrl.searchParams.set('key', apiKey);
        return searchUrl;
      },
      100,
      'search',
      observability ? { ...observability, language: spec.language } : { language: spec.language },
    );

    if (!searchResult.ok) {
      // NEVER cache transient API/network/quota failures!
      return {
        videos: [],
        fromCache: false,
        retrievalStatus:
          searchResult.errorKind === 'QUOTA_EXHAUSTED'
            ? 'QUOTA_EXHAUSTED'
            : searchResult.errorKind === 'NETWORK_ERROR'
              ? 'NETWORK_ERROR'
              : searchResult.errorKind === 'PROVIDER_UNCONFIGURED'
                ? 'PROVIDER_UNCONFIGURED'
                : 'API_ERROR',
        errorKind: searchResult.errorKind,
        errorDetail: searchResult.errorDetail,
        httpStatus: searchResult.status,
      };
    }

    const searchJson = (searchResult.json ?? {}) as {
      nextPageToken?: string;
      items?: Array<{ id?: { videoId?: string } }>;
    };
    const nextToken =
      typeof searchJson.nextPageToken === 'string' && searchJson.nextPageToken.trim()
        ? searchJson.nextPageToken.trim()
        : undefined;
    if (nextToken) {
      this.setNextPageToken(baseKey, nextToken);
      this.setNextPageToken(cacheKey, nextToken);
    } else {
      this.nextPageTokens.delete(baseKey);
    }

    const ids = Array.from(
      new Set(
        (searchJson.items ?? [])
          .map((item) => item.id?.videoId ?? '')
          .filter((id) => YOUTUBE_ID_REGEX.test(id)),
      ),
    );

    if (ids.length === 0) {
      if (cacheEmptyResult) {
        // Legitimate verified-empty response: cache with shorter TTL so repeated identical queries don't burn quota
        this.dbStore.setCachedDiscovery({
          cacheKey,
          normalizedQuery: spec.query,
          language: spec.language,
          videoIds: [],
          ttlMs: this.emptyResultCacheTtlMs,
        });
      }
      return { videos: [], nextPageToken: nextToken, fromCache: false, retrievalStatus: 'EMPTY_RESULTS' };
    }

    // Batched videos.list (1 unit total) with automatic multi-key failover & retry
    const detailsResult = await this.fetchWithKeyFailover(
      (apiKey) => {
        const detailsUrl = new URL('https://www.googleapis.com/youtube/v3/videos');
        detailsUrl.searchParams.set('part', 'snippet,contentDetails,statistics,status');
        detailsUrl.searchParams.set('id', ids.join(','));
        detailsUrl.searchParams.set('key', apiKey);
        return detailsUrl;
      },
      1,
      'videos',
      observability ? { ...observability, language: spec.language } : { language: spec.language },
    );

    if (!detailsResult.ok) {
      // NEVER cache when metadata hydration failed!
      return {
        videos: [],
        nextPageToken: nextToken,
        fromCache: false,
        retrievalStatus:
          detailsResult.errorKind === 'QUOTA_EXHAUSTED'
            ? 'QUOTA_EXHAUSTED'
            : detailsResult.errorKind === 'NETWORK_ERROR'
              ? 'NETWORK_ERROR'
              : 'API_ERROR',
        errorKind: detailsResult.errorKind,
        errorDetail: detailsResult.errorDetail,
        httpStatus: detailsResult.status,
      };
    }

    const detailsJson = (detailsResult.json ?? {}) as {
      items?: Array<{
        id?: string;
        snippet?: {
          title?: string;
          description?: string;
          channelId?: string;
          channelTitle?: string;
          publishedAt?: string;
          liveBroadcastContent?: string;
          defaultAudioLanguage?: string;
          defaultLanguage?: string;
          tags?: string[];
          thumbnails?: {
            high?: { url?: string };
            medium?: { url?: string };
            default?: { url?: string };
          };
        };
        contentDetails?: { duration?: string };
        statistics?: { viewCount?: string; likeCount?: string };
        status?: { embeddable?: boolean; privacyStatus?: string; uploadStatus?: string };
        player?: { embedHeight?: number | string; embedWidth?: number | string };
      }>;
    };

    const hydrated: CanonicalVideo[] = [];
    const seenHydratedIds = new Set<string>();

    for (const item of detailsJson.items ?? []) {
      const extId = item.id ?? '';
      if (!YOUTUBE_ID_REGEX.test(extId) || seenHydratedIds.has(extId)) continue;
      if (item.status?.embeddable === false) continue;
      if (item.status?.privacyStatus && item.status.privacyStatus.toLowerCase() !== 'public') continue;
      if (item.status?.uploadStatus && INVALID_UPLOAD_STATUSES.has(item.status.uploadStatus.toLowerCase())) continue;
      if (item.snippet?.liveBroadcastContent && item.snippet.liveBroadcastContent !== 'none') continue;

      const rawTitle = (item.snippet?.title ?? '').trim();
      const rawChannel = (item.snippet?.channelTitle ?? '').trim();
      if (rawTitle.length < 3 || rawChannel.length < 1) continue;

      const durationSeconds = parseIso8601Duration(item.contentDetails?.duration ?? '');
      if (typeof maxDurationSeconds === 'number') {
        if (!Number.isFinite(durationSeconds) || durationSeconds < 10 || durationSeconds > maxDurationSeconds) {
          continue;
        }
      } else if (scoreDurationDEC004(durationSeconds) === null) {
        continue;
      }

      const thumb =
        item.snippet?.thumbnails?.high?.url ||
        item.snippet?.thumbnails?.medium?.url ||
        item.snippet?.thumbnails?.default?.url ||
        `https://i.ytimg.com/vi/${extId}/hqdefault.jpg`;

      const rawAudioLang = (item.snippet?.defaultAudioLanguage ?? '').trim() || null;
      const rawDefaultLang = (item.snippet?.defaultLanguage ?? '').trim() || null;
      const detectedLangMeta = (rawAudioLang ?? rawDefaultLang ?? '').toLowerCase();
      const videoLang: TargetLanguage = detectedLangMeta.startsWith('ar')
        ? 'ar'
        : detectedLangMeta.startsWith('ru')
          ? 'ru'
          : detectedLangMeta.startsWith('en')
            ? 'en'
            : spec.language;

      const externalUrl = `https://www.youtube.com/watch?v=${extId}`;
      const rawTags = Array.isArray(item.snippet?.tags) ? item.snippet!.tags : [];
      const embedWidth = Number(item.player?.embedWidth ?? 0) || undefined;
      const embedHeight = Number(item.player?.embedHeight ?? 0) || undefined;
      const isVertical = detectIsVerticalVideo({
        urls: [externalUrl],
        title: rawTitle,
        tags: rawTags,
        width: embedWidth,
        height: embedHeight,
      });

      if (strictVerticalShorts && !isVertical) {
        continue;
      }

      const storedVideo = this.dbStore.upsertVideo({
        provider: 'YOUTUBE',
        externalVideoId: extId,
        title: rawTitle,
        description: (item.snippet?.description ?? '').trim().slice(0, 600),
        channelId: item.snippet?.channelId ?? 'unknown-channel',
        channelTitle: rawChannel,
        thumbnailUrl: thumb,
        durationSeconds,
        language: videoLang,
        publishedAt: item.snippet?.publishedAt ?? new Date().toISOString(),
        viewCount: Math.max(0, Number(item.statistics?.viewCount ?? 0) || 0),
        likeCount: Math.max(0, Number(item.statistics?.likeCount ?? 0) || 0),
        defaultAudioLanguage: rawAudioLang,
        ...(rawDefaultLang ? { defaultLanguage: rawDefaultLang } : {}),
        ...(rawTags.length > 0 ? { tags: rawTags } : {}),
        embeddable: true,
        externalUrl,
        isVertical,
        ...(embedWidth ? { width: embedWidth } : {}),
        ...(embedHeight ? { height: embedHeight } : {}),
        cachedAt: new Date().toISOString(),
      });
      if (strictVerticalShorts && !resolveVideoIsVertical(storedVideo)) {
        continue;
      }
      if (spec.languageMode && !passesInterestLanguageGate(storedVideo, spec.languageMode)) {
        continue;
      }
      seenHydratedIds.add(extId);
      hydrated.push(storedVideo);
    }

    hydrated.sort((a, b) => {
      const aVert = resolveVideoIsVertical(a) ? 1 : 0;
      const bVert = resolveVideoIsVertical(b) ? 1 : 0;
      if (bVert !== aVert) return bVert - aVert;
      return (isLikelyVerticalShort(b) ? 1 : 0) - (isLikelyVerticalShort(a) ? 1 : 0);
    });

    if (hydrated.length > 0 || cacheEmptyResult) {
      this.dbStore.setCachedDiscovery({
        cacheKey,
        normalizedQuery: spec.query,
        language: spec.language,
        videoIds: hydrated.map((v) => v.id),
        ttlMs: hydrated.length > 0 ? this.cacheTtlMs : this.emptyResultCacheTtlMs,
      });
    }

    return {
      videos: hydrated,
      nextPageToken: nextToken,
      fromCache: false,
      retrievalStatus: hydrated.length > 0 ? 'OK' : 'EMPTY_RESULTS',
    };
  }

  private async runSearchAndHydrate(
    spec: {
      query: string;
      queries?: string[];
      language: TargetLanguage;
      languageMode?: LanguagePreferenceMode;
      preferenceContext?: InterestPreferenceCacheContext;
      conceptTarget: string;
      subConceptTitle?: string;
      searchableConceptEn?: string;
      technicalTerms?: string[];
      requiredContextAnchors?: string[];
      retryPass?: number;
      excludeVideoIds?: string[];
      publishedAfter?: string;
      preferRecent?: boolean;
      strictVerticalShorts?: boolean;
    },
    allowNetwork: boolean,
    pageToken?: string,
    shortDurationOnly: boolean = true,
    maxDurationSeconds?: number,
    observability?: DiscoveryObservabilityContext,
  ): Promise<{
    videos: CanonicalVideo[];
    nextPageToken?: string;
    fromCache: boolean;
    retrievalStatus: RetrievalStatus;
    errorKind?: YouTubeFetchErrorKind;
    errorDetail?: string;
    httpStatus?: number;
  }> {
    const strictVerticalShorts = Boolean(spec.strictVerticalShorts);
    const effectiveShortDurationOnly = strictVerticalShorts ? true : shortDurationOnly;
    const retryPass = spec.retryPass ?? 1;
    const isDeepRetry = retryPass >= 2;
    const excludeSet =
      spec.excludeVideoIds && spec.excludeVideoIds.length > 0
        ? new Set(spec.excludeVideoIds.map((id) => id.trim()).filter(Boolean))
        : null;

    const baseKey = normalizeQueryCacheKey(
      spec.query,
      spec.language,
      undefined,
      effectiveShortDurationOnly,
      maxDurationSeconds,
    );
    const rawCacheKey = normalizeQueryCacheKey(
      spec.query,
      spec.language,
      pageToken,
      effectiveShortDurationOnly,
      maxDurationSeconds,
    );
    const recencySuffix = spec.publishedAfter ? `:after${spec.publishedAfter.slice(0, 10)}` : '';
    const verticalSuffix = strictVerticalShorts ? ':vertical' : '';
    const prefSuffix = buildPreferenceDiscoveryCacheSuffix(spec.preferenceContext);
    const cacheKey = `${rawCacheKey}${recencySuffix}${verticalSuffix}${prefSuffix}${isDeepRetry ? `:pass${retryPass}` : ''}`;

    const cached = this.dbStore.getCachedDiscovery(cacheKey);
    if (cached) {
      let filteredCached = excludeSet
        ? cached.filter((v) => !excludeSet.has(v.externalVideoId))
        : cached;
      if (strictVerticalShorts) {
        filteredCached = filteredCached.filter((v) => resolveVideoIsVertical(v));
      }
      if (spec.languageMode) {
        filteredCached = filteredCached.filter((v) =>
          passesInterestLanguageGate(v, spec.languageMode!),
        );
      }
      // On Pass 2 deep retry, if all cached entries were excluded, bypass cache to search deeper
      if (!isDeepRetry || filteredCached.length > 0 || cached.length === 0) {
        return {
          videos: filteredCached,
          nextPageToken: this.nextPageTokens.get(cacheKey) ?? this.nextPageTokens.get(baseKey),
          fromCache: true,
          retrievalStatus: 'CACHE_HIT',
        };
      }
    }

    if (!allowNetwork) {
      const quota = this.getAggregateQuotaStatus();
      return {
        videos: [],
        fromCache: false,
        retrievalStatus:
          !quota.providerConfigured
            ? 'PROVIDER_UNCONFIGURED'
            : quota.mode === 'CACHE_ONLY'
              ? 'QUOTA_EXHAUSTED'
              : 'BUDGET_EXHAUSTED',
        errorKind: !quota.providerConfigured
          ? 'PROVIDER_UNCONFIGURED'
          : quota.mode === 'CACHE_ONLY'
            ? 'QUOTA_EXHAUSTED'
            : undefined,
      };
    }

    const mode = this.getDiscoveryMode();
    const zeroCostAvailable = this.isZeroCostEnabled();
    const officialQuota = this.getOfficialApiQuotaStatus();
    const officialAvailable = officialQuota.hasKeys && officialQuota.mode !== 'CACHE_ONLY';

    // Mode 1: zero_cost_only — never touches official YouTube Data API v3 quota
    if (mode === 'zero_cost_only') {
      if (!zeroCostAvailable) {
        return {
          videos: [],
          fromCache: false,
          retrievalStatus: 'PROVIDER_UNCONFIGURED',
          errorKind: 'PROVIDER_UNCONFIGURED',
        };
      }
      const zeroRes = await this.runZeroCostSearchAndPersist(
        spec,
        cacheKey,
        effectiveShortDurationOnly,
        maxDurationSeconds,
        observability,
      );
      if (zeroRes.status === 'ok') {
        return { videos: zeroRes.videos, fromCache: false, retrievalStatus: 'OK', httpStatus: 200 };
      }
      if (zeroRes.status === 'blocked') {
        // NEVER cache blocked/error responses; signal unavailability so fallback chain triggers cleanly
        return {
          videos: [],
          fromCache: false,
          retrievalStatus: 'QUOTA_EXHAUSTED',
          errorKind: 'QUOTA_EXHAUSTED',
          errorDetail: zeroRes.errorReason,
          httpStatus: 429,
        };
      }
      if (!isDeepRetry) {
        this.dbStore.setCachedDiscovery({
          cacheKey,
          normalizedQuery: spec.query,
          language: spec.language,
          videoIds: [],
          ttlMs: this.emptyResultCacheTtlMs,
        });
      }
      return { videos: [], fromCache: false, retrievalStatus: 'EMPTY_RESULTS', httpStatus: 200 };
    }

    // Mode 2: zero_cost_first (DEFAULT) — Sticky Zero-Cost Escalation first; official API v3 only if blocked or all tiers exhausted
    if (mode === 'zero_cost_first' && zeroCostAvailable && !pageToken) {
      const zeroRes = await this.runZeroCostSearchAndPersist(
        spec,
        cacheKey,
        effectiveShortDurationOnly,
        maxDurationSeconds,
        observability,
      );
      if (zeroRes.status === 'ok') {
        return { videos: zeroRes.videos, fromCache: false, retrievalStatus: 'OK', httpStatus: 200 };
      }

      // Secondary backup: official YouTube Data API v3 when configured and not quota-exhausted
      if (officialAvailable) {
        const apiRes = await this.runOfficialApiSearchAndHydrate(
          spec,
          baseKey,
          cacheKey,
          pageToken,
          effectiveShortDurationOnly,
          maxDurationSeconds,
          observability,
          zeroRes.status !== 'blocked' && !isDeepRetry,
        );
        if (apiRes.retrievalStatus === 'OK') {
          const filteredApiVideos = excludeSet
            ? apiRes.videos.filter((v) => !excludeSet.has(v.externalVideoId))
            : apiRes.videos;
          return {
            ...apiRes,
            videos: filteredApiVideos,
            retrievalStatus: filteredApiVideos.length > 0 ? 'OK' : 'EMPTY_RESULTS',
          };
        }
        if (zeroRes.status === 'blocked') {
          // Both Zero-Cost Engine AND Official API failed/returned nothing -> trigger fallback chain
          return {
            videos: [],
            fromCache: false,
            retrievalStatus:
              apiRes.retrievalStatus === 'EMPTY_RESULTS'
                ? 'EMPTY_RESULTS'
                : 'QUOTA_EXHAUSTED',
            errorKind:
              apiRes.retrievalStatus === 'EMPTY_RESULTS'
                ? undefined
                : (apiRes.errorKind ?? 'QUOTA_EXHAUSTED'),
            errorDetail: apiRes.errorDetail ?? zeroRes.errorReason,
            httpStatus: apiRes.retrievalStatus === 'EMPTY_RESULTS' ? 200 : (apiRes.httpStatus || 429),
          };
        }
        return apiRes;
      }

      if (zeroRes.status === 'blocked') {
        // Both InnerTube & Invidious blocked and no usable official API key -> hand off to Dailymotion/PeerTube/Wikimedia
        return {
          videos: [],
          fromCache: false,
          retrievalStatus: 'QUOTA_EXHAUSTED',
          errorKind: 'QUOTA_EXHAUSTED',
          errorDetail: zeroRes.errorReason,
          httpStatus: 429,
        };
      }

      // Verified empty result across all escalation tiers with no official backup -> short 2h empty cache
      if (!isDeepRetry) {
        this.dbStore.setCachedDiscovery({
          cacheKey,
          normalizedQuery: spec.query,
          language: spec.language,
          videoIds: [],
          ttlMs: this.emptyResultCacheTtlMs,
        });
      }
      return { videos: [], fromCache: false, retrievalStatus: 'EMPTY_RESULTS', httpStatus: 200 };
    }

    // Mode 3: api_first (or official-only fallback / pageToken continuation)
    if (officialAvailable || !zeroCostAvailable) {
      const apiRes = await this.runOfficialApiSearchAndHydrate(
        spec,
        baseKey,
        cacheKey,
        pageToken,
        effectiveShortDurationOnly,
        maxDurationSeconds,
        observability,
        !isDeepRetry,
      );

      if (
        apiRes.retrievalStatus === 'OK' ||
        apiRes.retrievalStatus === 'EMPTY_RESULTS' ||
        !zeroCostAvailable
      ) {
        const filteredVideos = excludeSet
          ? apiRes.videos.filter((v) => !excludeSet.has(v.externalVideoId))
          : apiRes.videos;
        return {
          ...apiRes,
          videos: filteredVideos,
          retrievalStatus:
            apiRes.retrievalStatus === 'OK' && filteredVideos.length === 0
              ? 'EMPTY_RESULTS'
              : apiRes.retrievalStatus,
        };
      }

      // Automatic failover to Zero-Cost Engine on quota exhaustion, invalid/disabled/restricted key, or unconfigured key
      const zeroFallback = await this.runZeroCostSearchAndPersist(
        spec,
        cacheKey,
        effectiveShortDurationOnly,
        maxDurationSeconds,
        observability,
      );
      if (zeroFallback.status === 'ok') {
        return {
          videos: zeroFallback.videos,
          fromCache: false,
          retrievalStatus: 'OK',
          httpStatus: 200,
        };
      }
      if (zeroFallback.status === 'empty') {
        return {
          videos: [],
          fromCache: false,
          retrievalStatus: 'EMPTY_RESULTS',
          httpStatus: 200,
        };
      }
      return apiRes;
    }

    // api_first when official keys are unconfigured or exhausted -> run Zero-Cost Engine directly
    const zeroDirect = await this.runZeroCostSearchAndPersist(
      spec,
      cacheKey,
      effectiveShortDurationOnly,
      maxDurationSeconds,
      observability,
    );
    if (zeroDirect.status === 'ok') {
      return { videos: zeroDirect.videos, fromCache: false, retrievalStatus: 'OK', httpStatus: 200 };
    }
    if (zeroDirect.status === 'blocked') {
      return {
        videos: [],
        fromCache: false,
        retrievalStatus: 'QUOTA_EXHAUSTED',
        errorKind: 'QUOTA_EXHAUSTED',
        errorDetail: zeroDirect.errorReason,
        httpStatus: 429,
      };
    }
    if (!isDeepRetry) {
      this.dbStore.setCachedDiscovery({
        cacheKey,
        normalizedQuery: spec.query,
        language: spec.language,
        videoIds: [],
        ttlMs: this.emptyResultCacheTtlMs,
      });
    }
    return { videos: [], fromCache: false, retrievalStatus: 'EMPTY_RESULTS', httpStatus: 200 };
  }

  /**
   * Executes DEC-040 (<=4 queries), DEC-021 (24h cache), DEC-029 (multi-key 80%/95% circuit breaker),
   * and DEC-011 (Arabic-first with controlled English fallback when < 3 eligible AR clips).
   */
  async discoverForAnalysis(analysis: SourceAnalysis): Promise<DiscoveryResult> {
    const quota = this.getAggregateQuotaStatus();

    if (!quota.providerConfigured) {
      // DEC-059: Honest degradation — never fabricate YouTube videos or IDs
      return {
        providerConfigured: false,
        candidates: [],
        fallbackTriggered: false,
        quotaMode: 'PROVIDER_UNCONFIGURED',
        usedUnits: quota.usedUnits,
        dailyLimit: quota.dailyLimit,
      };
    }

    const allowNetwork = quota.mode !== 'CACHE_ONLY';
    const maxPrimaryQueries = quota.mode === 'CONSERVATION' ? 2 : 3;

    const primaryQueries =
      analysis.language === 'ar'
        ? analysis.searchQueries.filter((q) => q.language === 'ar').slice(0, maxPrimaryQueries)
        : analysis.searchQueries.slice(0, maxPrimaryQueries);

    const effectivePrimary =
      primaryQueries.length > 0 ? primaryQueries : analysis.searchQueries.slice(0, maxPrimaryQueries);

    const seen = new Set<string>();
    const candidates: CandidateVideoInput[] = [];

    const appendUnique = (
      found: CanonicalVideo[],
      conceptTarget: string,
      isFallbackLanguage: boolean,
    ) => {
      for (const video of found) {
        if (seen.has(video.externalVideoId)) continue;
        seen.add(video.externalVideoId);
        candidates.push({
          video,
          matchedConcept: conceptTarget,
          isFallbackLanguage,
        });
      }
    };

    if (effectivePrimary[0]) {
      const shortsSpec = buildShortsQuery(effectivePrimary[0]);
      const { videos: shortsFound } = await this.runSearchAndHydrate(
        shortsSpec,
        allowNetwork,
        undefined,
        true,
      );
      appendUnique(shortsFound, shortsSpec.conceptTarget, false);
    }

    for (const q of effectivePrimary) {
      if (candidates.length >= 14) break;
      const curQuota = this.getAggregateQuotaStatus();
      const { videos: found } = await this.runSearchAndHydrate(
        q,
        curQuota.mode !== 'CACHE_ONLY',
        undefined,
        true,
      );
      appendUnique(found, q.conceptTarget, false);
    }

    if (candidates.length < 4 && effectivePrimary[0]) {
      const postQuota = this.getAggregateQuotaStatus();
      const { videos: broader } = await this.runSearchAndHydrate(
        effectivePrimary[0],
        postQuota.mode !== 'CACHE_ONLY',
        undefined,
        false,
      );
      appendUnique(broader, effectivePrimary[0].conceptTarget, false);
    }

    let fallbackTriggered = false;
    const eligibleArabicCount = candidates.filter((c) => c.video.language === 'ar').length;

    if (shouldTriggerArabicFallbackDEC011(analysis.language, eligibleArabicCount)) {
      const enFallbackQuery = buildShortsQuery(
        analysis.searchQueries.find((q) => q.language === 'en') ?? {
          query: `${analysis.topic} explained`,
          language: 'en' as const,
          conceptTarget: analysis.concepts[0] ?? analysis.topic,
        },
      );

      const postQuota = this.getAggregateQuotaStatus();
      const { videos: fallbackFound } = await this.runSearchAndHydrate(
        enFallbackQuery,
        postQuota.mode !== 'CACHE_ONLY',
        undefined,
        true,
      );
      if (fallbackFound.length > 0) {
        fallbackTriggered = true;
      }
      appendUnique(fallbackFound, enFallbackQuery.conceptTarget, true);
    }

    candidates.sort((a, b) => {
      if (a.isFallbackLanguage !== b.isFallbackLanguage) {
        return a.isFallbackLanguage ? 1 : -1;
      }
      return (isLikelyVerticalShort(b.video) ? 1 : 0) - (isLikelyVerticalShort(a.video) ? 1 : 0);
    });

    const finalQuota = this.getAggregateQuotaStatus();
    return {
      providerConfigured: true,
      candidates,
      fallbackTriggered,
      quotaMode: finalQuota.mode,
      usedUnits: finalQuota.usedUnits,
      dailyLimit: finalQuota.dailyLimit,
    };
  }

  /**
   * Fetches the next batch of fresh, unseen short videos when a learner swipes near the end of Reels.
   */
  async discoverMoreForAnalysis(input: {
    analysis: SourceAnalysis;
    existingExternalVideoIds: Set<string>;
    page: number;
    conceptFilter?: string;
  }): Promise<DiscoveryMoreResult> {
    const quota = this.getAggregateQuotaStatus();

    if (!quota.providerConfigured) {
      return {
        providerConfigured: false,
        candidates: [],
        quotaMode: 'PROVIDER_UNCONFIGURED',
        usedUnits: quota.usedUnits,
        dailyLimit: quota.dailyLimit,
        hasMore: false,
        nextPage: input.page + 1,
      };
    }

    if (input.page > MAX_EXPANSION_PAGES || quota.mode === 'CACHE_ONLY') {
      return {
        providerConfigured: true,
        candidates: [],
        quotaMode: quota.mode,
        usedUnits: quota.usedUnits,
        dailyLimit: quota.dailyLimit,
        hasMore: false,
        nextPage: input.page + 1,
      };
    }

    const seen = new Set<string>(input.existingExternalVideoIds);
    const candidates: CandidateVideoInput[] = [];
    const maxNetworkCalls = quota.mode === 'CONSERVATION' ? 1 : 2;
    let networkCallsMade = 0;

    if (!input.conceptFilter) {
      const tokenSpecs: SearchQuerySpec[] = [];
      if (input.analysis.searchQueries[0]) {
        tokenSpecs.push(buildShortsQuery(input.analysis.searchQueries[0]));
      }
      tokenSpecs.push(...input.analysis.searchQueries);

      for (const q of tokenSpecs) {
        if (networkCallsMade >= maxNetworkCalls) break;
        const baseKey = normalizeQueryCacheKey(q.query, q.language, undefined, true);
        const token = this.nextPageTokens.get(baseKey);
        if (!token) continue;

        const currentQuota = this.getAggregateQuotaStatus();
        if (currentQuota.mode === 'CACHE_ONLY') break;

        const { videos, fromCache } = await this.runSearchAndHydrate(q, true, token, true);
        if (!fromCache) networkCallsMade += 1;
        for (const video of videos) {
          if (seen.has(video.externalVideoId)) continue;
          seen.add(video.externalVideoId);
          candidates.push({
            video,
            matchedConcept: q.conceptTarget,
            isFallbackLanguage: input.analysis.language === 'ar' && video.language !== 'ar',
          });
        }
      }
    }

    let lastPageExplored = input.page;
    for (let currentPage = input.page; currentPage <= MAX_EXPANSION_PAGES; currentPage++) {
      lastPageExplored = currentPage;
      const expansionQueries = buildExpansionQueries(input.analysis, currentPage, input.conceptFilter);
      for (const q of expansionQueries) {
        if (networkCallsMade >= maxNetworkCalls && candidates.length >= 3) break;
        if (networkCallsMade >= maxNetworkCalls + 1) break;

        const currentQuota = this.getAggregateQuotaStatus();
        if (currentQuota.mode === 'CACHE_ONLY') break;

        const { videos, fromCache } = await this.runSearchAndHydrate(q, true, undefined, true);
        if (!fromCache) networkCallsMade += 1;
        for (const video of videos) {
          if (seen.has(video.externalVideoId)) continue;
          seen.add(video.externalVideoId);
          candidates.push({
            video,
            matchedConcept: q.conceptTarget,
            isFallbackLanguage: input.analysis.language === 'ar' && video.language !== 'ar',
          });
        }
      }
      if (candidates.length >= 3 || networkCallsMade >= maxNetworkCalls) {
        break;
      }
    }

    candidates.sort(
      (a, b) => (isLikelyVerticalShort(b.video) ? 1 : 0) - (isLikelyVerticalShort(a.video) ? 1 : 0),
    );

    const finalQuota = this.getAggregateQuotaStatus();
    const hasMore =
      candidates.length > 0 &&
      lastPageExplored < MAX_EXPANSION_PAGES &&
      finalQuota.mode !== 'CACHE_ONLY';

    return {
      providerConfigured: true,
      candidates,
      quotaMode: finalQuota.mode,
      usedUnits: finalQuota.usedUnits,
      dailyLimit: finalQuota.dailyLimit,
      hasMore,
      nextPage: lastPageExplored + 1,
    };
  }

  /**
   * Executes strict short-video multi-angle query discovery (default maxDurationSeconds = 120)
   * using the configured YouTube API key pool with automatic failover.
   */
  async discoverByQueries(
    specs: SearchQuerySpec[],
    options: {
      maxDurationSeconds?: number;
      existingExternalVideoIds?: Set<string>;
      maxNetworkCalls?: number;
      preferredLanguage?: 'en' | 'ar';
      languageMode?: LanguagePreferenceMode;
      preferenceContext?: InterestPreferenceCacheContext;
      publishedAfter?: string;
      preferRecent?: boolean;
      preferShorts?: boolean;
      strictVerticalShorts?: boolean;
    } = {},
  ): Promise<DiscoveryResult> {
    const quota = this.getAggregateQuotaStatus();
    const maxDuration = Math.min(120, Math.max(15, Math.floor(options.maxDurationSeconds ?? 120)));
    const strictVerticalShorts = Boolean(options.strictVerticalShorts);
    const preferShorts = strictVerticalShorts ? true : (options.preferShorts ?? true);
    const languageMode = options.languageMode ?? options.preferenceContext?.languageMode;
    const effectivePreferenceContext: InterestPreferenceCacheContext | undefined =
      options.preferenceContext
        ? {
            ...options.preferenceContext,
            languageMode: options.preferenceContext.languageMode ?? languageMode,
            maxDurationSeconds: options.preferenceContext.maxDurationSeconds ?? maxDuration,
          }
        : undefined;

    if (!quota.providerConfigured) {
      return {
        providerConfigured: false,
        candidates: [],
        fallbackTriggered: false,
        quotaMode: 'PROVIDER_UNCONFIGURED',
        usedUnits: quota.usedUnits,
        dailyLimit: quota.dailyLimit,
      };
    }

    const seen = new Set<string>(options.existingExternalVideoIds ?? []);
    const candidates: CandidateVideoInput[] = [];
    const maxCalls = options.maxNetworkCalls ?? (quota.mode === 'CONSERVATION' ? 2 : 3);
    let networkCalls = 0;

    const collectVideos = (videos: CanonicalVideo[], conceptTarget: string) => {
      for (const video of videos) {
        if (video.durationSeconds < 10 || video.durationSeconds > maxDuration) continue;
        if (strictVerticalShorts && !resolveVideoIsVertical(video)) continue;
        if (languageMode && !passesInterestLanguageGate(video, languageMode)) continue;
        if (seen.has(video.externalVideoId)) continue;
        seen.add(video.externalVideoId);
        const isFallbackLanguage =
          languageMode === 'both'
            ? false
            : options.preferredLanguage === 'ar'
              ? !detectArabicVideoSignals(video).isArabic
              : Boolean(options.preferredLanguage) && video.language !== options.preferredLanguage;
        candidates.push({
          video,
          matchedConcept: conceptTarget,
          isFallbackLanguage,
        });
      }
    };

    const attemptedQueryKeys = new Set<string>();

    for (const rawSpec of specs) {
      const effectiveSpecLang: 'en' | 'ar' =
        languageMode === 'ar'
          ? 'ar'
          : languageMode === 'en'
            ? 'en'
            : rawSpec.language === 'ar'
              ? 'ar'
              : 'en';
      const normalizedRawSpec: SearchQuerySpec = {
        ...rawSpec,
        language: effectiveSpecLang,
      };
      const spec = strictVerticalShorts ? buildShortsQuery(normalizedRawSpec) : normalizedRawSpec;
      attemptedQueryKeys.add(spec.query.toLowerCase());
      const currentQuota = this.getAggregateQuotaStatus();
      const allowNetwork = currentQuota.mode !== 'CACHE_ONLY' && networkCalls < maxCalls;
      const { videos, fromCache } = await this.runSearchAndHydrate(
        {
          ...spec,
          languageMode,
          preferenceContext: effectivePreferenceContext,
          publishedAfter: options.publishedAfter,
          preferRecent: options.preferRecent,
          strictVerticalShorts,
          excludeVideoIds:
            seen.size > 0 ? Array.from(seen).slice(0, 100) : undefined,
        },
        allowNetwork,
        undefined,
        preferShorts,
        maxDuration,
      );
      if (!fromCache && allowNetwork) {
        networkCalls += 1;
      }

      collectVideos(videos, spec.conceptTarget);
    }

    // In strict vertical Shorts mode (INTEREST_MODE), if initial queries returned too few
    // valid vertical Shorts, rotate to another hybrid query from the user's SAME selected topics
    // and SAME language — NEVER falling back to horizontal videos or violating the language setting.
    if (strictVerticalShorts && candidates.length < 3 && specs.length > 0) {
      const rotatedBroadShortsSpecs: SearchQuerySpec[] = [];
      for (const spec of specs) {
        const baseTopic =
          (spec.conceptTarget ?? '').trim() ||
          spec.query.replace(/#shorts?\b|\bshorts\b/gi, '').trim();
        if (!baseTopic) continue;
        const targetLang: 'ar' | 'en' =
          languageMode === 'ar'
            ? 'ar'
            : languageMode === 'en'
              ? 'en'
              : spec.language === 'ar'
                ? 'ar'
                : 'en';
        const broadenedVariants =
          targetLang === 'ar'
            ? buildHybridArabicShortQueries(baseTopic, {
                specialization: effectivePreferenceContext?.specialization,
                difficulty: effectivePreferenceContext?.difficulty,
                maxDurationSeconds: maxDuration,
              })
            : buildEnglishShortQueries(baseTopic, {
                specialization: effectivePreferenceContext?.specialization,
                difficulty: effectivePreferenceContext?.difficulty,
                maxDurationSeconds: maxDuration,
              });
        for (const variant of broadenedVariants) {
          const cleanVariant = variant.replace(/\s+/g, ' ').trim();
          const key = cleanVariant.toLowerCase();
          if (attemptedQueryKeys.has(key)) continue;
          attemptedQueryKeys.add(key);
          rotatedBroadShortsSpecs.push({
            query: cleanVariant,
            language: targetLang,
            conceptTarget: spec.conceptTarget ?? baseTopic,
          });
        }
      }

      for (const broadSpec of rotatedBroadShortsSpecs) {
        if (candidates.length >= 3) break;
        const currentQuota = this.getAggregateQuotaStatus();
        const allowNetwork = currentQuota.mode !== 'CACHE_ONLY' && networkCalls < maxCalls;
        if (!allowNetwork) break;

        const { videos, fromCache } = await this.runSearchAndHydrate(
          {
            ...broadSpec,
            languageMode,
            preferenceContext: effectivePreferenceContext,
            preferRecent: options.preferRecent,
            strictVerticalShorts: true,
            excludeVideoIds:
              seen.size > 0 ? Array.from(seen).slice(0, 100) : undefined,
          },
          allowNetwork,
          undefined,
          true,
          maxDuration,
        );
        if (!fromCache) {
          networkCalls += 1;
        }
        collectVideos(videos, broadSpec.conceptTarget);
      }
    }

    candidates.sort((a, b) => {
      if (options.preferRecent) {
        const aTime = Date.parse(a.video.publishedAt) || 0;
        const bTime = Date.parse(b.video.publishedAt) || 0;
        if (bTime !== aTime) return bTime - aTime;
      }
      const aVert = resolveVideoIsVertical(a.video) ? 1 : 0;
      const bVert = resolveVideoIsVertical(b.video) ? 1 : 0;
      if (bVert !== aVert) return bVert - aVert;
      return (isLikelyVerticalShort(b.video) ? 1 : 0) - (isLikelyVerticalShort(a.video) ? 1 : 0);
    });

    const finalQuota = this.getAggregateQuotaStatus();
    return {
      providerConfigured: true,
      candidates,
      fallbackTriggered: candidates.some((c) => c.isFallbackLanguage),
      quotaMode: finalQuota.mode,
      usedUnits: finalQuota.usedUnits,
      dailyLimit: finalQuota.dailyLimit,
    };
  }

  /**
   * Invalidates ONLY cache entries affected by a single sub-topic's fallback search or duration change,
   * leaving all unrelated sub-topics and unaffected language cache entries intact.
   */
  invalidateSubTopicDurationCache(input: {
    subTopic: SubTopicUnit;
    topicHash?: string;
    languages: TargetLanguage[];
    maxDurationSeconds: number;
  }): number {
    const keys = resolveTargetedFallbackCacheKeys(input);
    let removed = 0;
    for (const key of keys) {
      removed += this.dbStore.invalidateCachedDiscovery(key);
    }
    return removed;
  }

  /**
   * Stage 3 & 4: Sequential sub-topic discovery for a single (subTopic, language, maxDurationSeconds).
   * - Cache-first lookup by versioned key (normalized concept identity + language + maxDuration + strategy).
   * - Re-validates cached videos through Mandatory Hard Gates so stale entries never bypass current limits.
   * - Prioritizes exact technical queries first and stops early when a sufficiently strong verified candidate is found.
   * - Never caches transient API/network/quota failures as empty results, and distinguishes failures from empty results.
   */
  async discoverForSubTopicLanguage(input: {
    subTopic: SubTopicUnit;
    language: TargetLanguage;
    maxDurationSeconds: number;
    parentTopic?: string;
    overrideQueries?: string[];
    bypassTopicCache?: boolean;
    allowEnglishFallback?: boolean;
    topicHash?: string;
    maxQueries?: number;
    maxCandidates?: number;
    minRelevanceThreshold?: number;
    allowNetwork?: boolean;
    observability?: DiscoveryObservabilityContext;
  }): Promise<{
    providerConfigured: boolean;
    candidates: VideoCandidateForScoring[];
    fromCache: boolean;
    earlyStopped: boolean;
    retrievalStatus: RetrievalStatus;
    errorKind?: YouTubeFetchErrorKind;
    errorDetail?: string;
    networkCallsMade: number;
    quotaMode: 'NORMAL' | 'CONSERVATION' | 'CACHE_ONLY' | 'PROVIDER_UNCONFIGURED';
    usedUnits: number;
    dailyLimit: number;
  }> {
    const quota = this.getAggregateQuotaStatus();
    const obsBase = {
      stage: input.observability?.stage ?? ('DISCOVERING' as PipelineStageName),
      jobId: input.observability?.jobId,
      documentId: input.observability?.documentId,
      pageNumber: input.observability?.pageNumber ?? input.subTopic.pageNumber,
      unitId: input.observability?.unitId ?? input.subTopic.unitId,
      language: String(input.language),
    };

    if (
      (input.language as string) !== 'ar' &&
      (input.language as string) !== 'en' &&
      (input.language as string) !== 'ru'
    ) {
      logPipelineEvent('warn', 'discovery.unsupported_language', {
        ...obsBase,
        failureCategory: 'UNSUPPORTED_LANGUAGE',
      });
      return {
        providerConfigured: quota.providerConfigured,
        candidates: [],
        fromCache: false,
        earlyStopped: false,
        retrievalStatus: 'UNSUPPORTED_LANGUAGE',
        networkCallsMade: 0,
        quotaMode: quota.mode,
        usedUnits: quota.usedUnits,
        dailyLimit: quota.dailyLimit,
      };
    }

    const safeMaxDuration = Math.min(300, Math.max(30, Math.floor(input.maxDurationSeconds)));
    const shortDurationOnly = safeMaxDuration <= 240;
    const normalizedConcept = computeNormalizedConceptKey(input.subTopic);
    const conceptIdentity = input.topicHash?.trim()
      ? `${normalizedConcept}_${input.topicHash.trim()}`
      : normalizedConcept;
    const topicCacheKey = buildSubTopicCacheKey({
      conceptKey: conceptIdentity,
      language: input.language,
      maxDurationSeconds: safeMaxDuration,
      shortDurationOnly,
    });

    const maxCandidates = Math.max(
      1,
      Math.min(15, Math.floor(input.maxCandidates ?? this.maxCandidatesPerSubTopic)),
    );

    // 1. Cache-first lookup with mandatory Hard Gate re-verification
    const cachedVideos = input.bypassTopicCache ? null : this.dbStore.getCachedDiscovery(topicCacheKey);
    if (cachedVideos) {
      const seenCached = new Set<string>();
      const verified: VideoCandidateForScoring[] = [];
      for (const video of cachedVideos) {
        const cand: VideoCandidateForScoring = {
          video,
          likeCount: video.likeCount ?? 0,
          defaultAudioLanguage: video.defaultAudioLanguage ?? null,
        };
        if (
          !evaluateHardGates(cand, input.language, safeMaxDuration, {
            seenVideoIds: seenCached,
            subTopic: input.subTopic,
            allowEnglishFallback: input.allowEnglishFallback,
          }).passed
        ) {
          continue;
        }
        seenCached.add(video.externalVideoId);
        verified.push(cand);
        if (verified.length >= maxCandidates) break;
      }

      logPipelineEvent(
        'info',
        'discovery.subtopic_cache_hit',
        { ...obsBase, stage: 'CACHE_LOOKUP' },
        { candidateCount: verified.length, maxDurationSeconds: safeMaxDuration },
      );

      return {
        providerConfigured: quota.providerConfigured,
        candidates: verified,
        fromCache: true,
        earlyStopped: false,
        retrievalStatus: 'CACHE_HIT',
        networkCallsMade: 0,
        quotaMode: quota.mode,
        usedUnits: quota.usedUnits,
        dailyLimit: quota.dailyLimit,
      };
    }

    if (!quota.providerConfigured) {
      logPipelineEvent('warn', 'discovery.provider_unconfigured', {
        ...obsBase,
        failureCategory: 'PROVIDER_UNCONFIGURED',
      });
      return {
        providerConfigured: false,
        candidates: [],
        fromCache: false,
        earlyStopped: false,
        retrievalStatus: 'PROVIDER_UNCONFIGURED',
        networkCallsMade: 0,
        quotaMode: 'PROVIDER_UNCONFIGURED',
        usedUnits: quota.usedUnits,
        dailyLimit: quota.dailyLimit,
      };
    }

    const rawQueries =
      input.overrideQueries && input.overrideQueries.length > 0
        ? input.overrideQueries.map((q) => q.trim()).filter((q) => q.length >= 3)
        : buildTargetedSubTopicQueries(input.subTopic, input.language, input.parentTopic);
    const prioritizedQueries = (
      input.overrideQueries && input.overrideQueries.length > 0
        ? rawQueries
        : prioritizeSubTopicQueries(input.subTopic, rawQueries)
    ).slice(0, Math.max(1, Math.min(3, input.maxQueries ?? 3)));

    const earlyStopTarget = Math.max(
      input.minRelevanceThreshold ?? 80,
      this.earlyStopRelevanceThreshold,
    );
    const seenIds = new Set<string>();
    const verifiedCandidates: VideoCandidateForScoring[] = [];
    let networkCallsMade = 0;
    let earlyStopped = false;
    let hadApiError = false;
    let hadNetworkError = false;
    let hadQuotaExhausted = false;
    let hadBudgetExhausted = false;
    let hadSuccessfulQuery = false;
    let lastErrorKind: YouTubeFetchErrorKind | undefined;
    let lastErrorDetail: string | undefined;
    let bestRelevanceSeen = 0;

    // Run up to 2-3 smart queries (stopping early as soon as a strong verified candidate meets relevance threshold)
    // instead of collapsing to a single query that could return off-topic raw hits.
    const queriesToRun = prioritizedQueries;

    for (let qIdx = 0; qIdx < queriesToRun.length; qIdx++) {
      const qText = queriesToRun[qIdx]!;
      const currentQuota = this.getAggregateQuotaStatus();
      const canHitNetwork =
        (input.allowNetwork ?? true) && currentQuota.mode !== 'CACHE_ONLY';

      const { videos, fromCache, retrievalStatus, errorKind, errorDetail } =
        await this.runSearchAndHydrate(
          {
            query: qText,
            queries: prioritizedQueries,
            language: input.language,
            conceptTarget: input.subTopic.title,
            subConceptTitle: input.subTopic.title,
            technicalTerms: input.subTopic.keywordsEnglish,
            requiredContextAnchors: [
              ...(input.parentTopic ? [input.parentTopic] : []),
              ...input.subTopic.keywordsPrimary.slice(0, 2),
            ],
          },
          canHitNetwork,
          undefined,
          shortDurationOnly,
          safeMaxDuration,
          obsBase,
        );

      if (!fromCache && canHitNetwork) {
        networkCallsMade += 1;
      }

      if (errorKind) lastErrorKind = errorKind;
      if (errorDetail) lastErrorDetail = errorDetail;

      if (retrievalStatus === 'QUOTA_EXHAUSTED') {
        hadQuotaExhausted = true;
      } else if (retrievalStatus === 'NETWORK_ERROR') {
        hadNetworkError = true;
      } else if (retrievalStatus === 'API_ERROR') {
        hadApiError = true;
      } else if (retrievalStatus === 'BUDGET_EXHAUSTED') {
        hadBudgetExhausted = true;
      } else if (
        retrievalStatus === 'OK' ||
        retrievalStatus === 'CACHE_HIT' ||
        retrievalStatus === 'EMPTY_RESULTS'
      ) {
        hadSuccessfulQuery = true;
      }

      for (const video of videos) {
        if (verifiedCandidates.length >= maxCandidates) break;
        const candidate: VideoCandidateForScoring = {
          video,
          likeCount: video.likeCount ?? 0,
          defaultAudioLanguage: video.defaultAudioLanguage ?? null,
        };
        const gate = evaluateHardGates(candidate, input.language, safeMaxDuration, {
          seenVideoIds: seenIds,
          subTopic: input.subTopic,
          allowEnglishFallback: input.allowEnglishFallback,
        });
        if (!gate.passed) continue;

        seenIds.add(video.externalVideoId);
        verifiedCandidates.push(candidate);

        const score = calculateRelevanceScore(input.subTopic, candidate, safeMaxDuration).relevanceScore;
        if (score > bestRelevanceSeen) {
          bestRelevanceSeen = score;
        }
      }

      // Early-stop: avoid wasting extra YouTube search quota once a strong verified candidate is found
      if (bestRelevanceSeen >= earlyStopTarget) {
        if (qIdx < queriesToRun.length - 1) {
          earlyStopped = true;
        }
        break;
      }
      if (verifiedCandidates.length >= maxCandidates) break;
      if (hadQuotaExhausted) break;
    }

    verifiedCandidates.sort((a, b) => {
      const aScore = calculateRelevanceScore(input.subTopic, a, safeMaxDuration).relevanceScore;
      const bScore = calculateRelevanceScore(input.subTopic, b, safeMaxDuration).relevanceScore;
      if (bScore !== aScore) return bScore - aScore;
      const aWhite = WHITELISTED_EDUCATIONAL_CHANNELS.has(a.video.channelTitle.toLowerCase()) ? 1 : 0;
      const bWhite = WHITELISTED_EDUCATIONAL_CHANNELS.has(b.video.channelTitle.toLowerCase()) ? 1 : 0;
      if (bWhite !== aWhite) return bWhite - aWhite;
      return a.video.externalVideoId.localeCompare(b.video.externalVideoId);
    });

    const hadTransientFailure = hadApiError || hadNetworkError;

    // Safe caching: NEVER cache transient API/network/quota failures or budget-skipped results as empty!
    const safeToCache =
      !input.bypassTopicCache &&
      ((verifiedCandidates.length > 0 && !hadTransientFailure) ||
        (hadSuccessfulQuery && !hadTransientFailure && !hadQuotaExhausted && !hadBudgetExhausted));

    if (safeToCache) {
      this.dbStore.setCachedDiscovery({
        cacheKey: topicCacheKey,
        normalizedQuery: `${input.subTopic.title} [${input.language}]`,
        language: input.language,
        videoIds: verifiedCandidates.map((c) => c.video.id),
        ttlMs: verifiedCandidates.length > 0 ? this.cacheTtlMs : this.emptyResultCacheTtlMs,
      });
    }

    let finalStatus: RetrievalStatus;
    if (verifiedCandidates.length > 0) {
      finalStatus = 'OK';
    } else if (hadQuotaExhausted) {
      finalStatus = 'QUOTA_EXHAUSTED';
    } else if (hadNetworkError && !hadApiError) {
      finalStatus = 'NETWORK_ERROR';
    } else if (hadApiError) {
      finalStatus = 'API_ERROR';
    } else if (hadBudgetExhausted && !hadSuccessfulQuery) {
      finalStatus = 'BUDGET_EXHAUSTED';
    } else {
      finalStatus = 'EMPTY_RESULTS';
    }

    if (
      finalStatus === 'QUOTA_EXHAUSTED' ||
      finalStatus === 'NETWORK_ERROR' ||
      finalStatus === 'API_ERROR' ||
      finalStatus === 'BUDGET_EXHAUSTED'
    ) {
      logPipelineEvent(
        'warn',
        'discovery.subtopic_search_failed',
        { ...obsBase, failureCategory: finalStatus },
        { networkCallsMade, maxDurationSeconds: safeMaxDuration },
      );
    }

    const finalQuota = this.getAggregateQuotaStatus();
    return {
      providerConfigured: true,
      candidates: verifiedCandidates,
      fromCache: false,
      earlyStopped,
      retrievalStatus: finalStatus,
      errorKind: verifiedCandidates.length > 0 ? undefined : lastErrorKind,
      errorDetail: verifiedCandidates.length > 0 ? undefined : lastErrorDetail,
      networkCallsMade,
      quotaMode: finalQuota.mode,
      usedUnits: finalQuota.usedUnits,
      dailyLimit: finalQuota.dailyLimit,
    };
  }

  /**
   * Context-anchored short-video discovery for the Deep Progressive Curriculum pipeline.
   * Reuses the existing 3-Way YouTube pipeline (`runSearchAndHydrate`, multi-key failover,
   * concurrency limiter, and 24h SQLite cache) with explicit `relevanceLanguage = language`
   * across `ar`, `en`, and `ru`.
   */
  async discoverForContextAnchoredQueries(input: {
    queries: string[];
    language: TargetLanguage;
    conceptTarget: string;
    subConceptTitle?: string;
    searchableConceptEn?: string;
    technicalTerms?: string[];
    requiredContextAnchors?: string[];
    retryPass?: number;
    excludeVideoIds?: string[];
    maxDurationSeconds?: number;
    maxQueries?: number;
    allowNetwork?: boolean;
    observability?: DiscoveryObservabilityContext;
  }): Promise<{
    providerConfigured: boolean;
    videos: CanonicalVideo[];
    retrievalStatus: RetrievalStatus;
    errorKind?: YouTubeFetchErrorKind;
    errorDetail?: string;
    httpStatus?: number;
    networkCallsMade: number;
  }> {
    const quota = this.getAggregateQuotaStatus();
    if (!quota.providerConfigured) {
      return {
        providerConfigured: false,
        videos: [],
        retrievalStatus: 'PROVIDER_UNCONFIGURED',
        errorKind: 'PROVIDER_UNCONFIGURED',
        networkCallsMade: 0,
      };
    }

    const safeMaxDuration = Math.min(300, Math.max(30, Math.floor(input.maxDurationSeconds ?? 240)));
    const shortDurationOnly = safeMaxDuration <= 240;
    const queries = input.queries
      .map((q) => q.trim())
      .filter((q) => q.length >= 3)
      .slice(0, Math.max(1, Math.min(4, input.maxQueries ?? 3)));

    const excludeSet =
      input.excludeVideoIds && input.excludeVideoIds.length > 0
        ? new Set(input.excludeVideoIds.map((id) => id.trim()).filter(Boolean))
        : null;

    const seenIds = new Set<string>();
    const collected: CanonicalVideo[] = [];
    let networkCallsMade = 0;
    let lastStatus: RetrievalStatus = 'EMPTY_RESULTS';
    let lastErrorKind: YouTubeFetchErrorKind | undefined;
    let lastErrorDetail: string | undefined;
    let lastHttpStatus: number | undefined;

    const queriesToExecute = queries;

    for (const query of queriesToExecute) {
      const searchOut = await this.runSearchAndHydrate(
        {
          query,
          queries,
          language: input.language,
          conceptTarget: input.conceptTarget,
          subConceptTitle: input.subConceptTitle ?? input.conceptTarget,
          searchableConceptEn: input.searchableConceptEn,
          technicalTerms: input.technicalTerms,
          requiredContextAnchors: input.requiredContextAnchors,
          retryPass: input.retryPass,
          excludeVideoIds: input.excludeVideoIds,
        },
        input.allowNetwork ?? true,
        undefined,
        shortDurationOnly,
        safeMaxDuration,
        input.observability,
      );

      if (!searchOut.fromCache && (searchOut.retrievalStatus === 'OK' || searchOut.retrievalStatus === 'EMPTY_RESULTS')) {
        networkCallsMade += 1;
      }
      lastStatus = searchOut.retrievalStatus;
      if (searchOut.errorKind) lastErrorKind = searchOut.errorKind;
      if (searchOut.errorDetail) lastErrorDetail = searchOut.errorDetail;
      if (searchOut.httpStatus) lastHttpStatus = searchOut.httpStatus;

      for (const video of searchOut.videos) {
        if (!video.embeddable || seenIds.has(video.externalVideoId)) continue;
        if (excludeSet?.has(video.externalVideoId)) continue;
        seenIds.add(video.externalVideoId);
        collected.push(video);
      }

      if (collected.length >= 10) break;
      if (
        searchOut.retrievalStatus === 'QUOTA_EXHAUSTED' ||
        searchOut.retrievalStatus === 'PROVIDER_UNCONFIGURED' ||
        searchOut.errorKind === 'API_NOT_ENABLED' ||
        searchOut.errorKind === 'KEY_INVALID' ||
        searchOut.errorKind === 'KEY_RESTRICTED'
      ) {
        break;
      }
    }

    return {
      providerConfigured: true,
      videos: collected,
      retrievalStatus: collected.length > 0 ? 'OK' : lastStatus,
      errorKind: collected.length > 0 ? undefined : lastErrorKind,
      errorDetail: collected.length > 0 ? undefined : lastErrorDetail,
      httpStatus: collected.length > 0 ? 200 : lastHttpStatus,
      networkCallsMade,
    };
  }
}

export const videoDiscoveryProvider = new YouTubeDataApiAdapter();

