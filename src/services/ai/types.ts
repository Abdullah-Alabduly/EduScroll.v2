import type {
  BatchedRelevanceItem,
  CanonicalVideo,
  ContentLanguage,
  DifficultyLevel,
  SearchQuerySpec,
  SourceAnalysis,
} from '../../shared/contracts.ts';
import type {
  ConceptExtractionOutput,
  PageExtractionDiagnostic,
  PageUnit,
  SubTopicUnit,
  TargetLanguage,
} from '../../shared/sequential-curation.ts';

export type {
  BatchedRelevanceItem,
  CanonicalVideo,
  ConceptExtractionOutput,
  ContentLanguage,
  DifficultyLevel,
  PageExtractionDiagnostic,
  PageUnit,
  SearchQuerySpec,
  SourceAnalysis,
  SubTopicUnit,
  TargetLanguage,
};

// ============================================================================
// Locked Provider, Free-Only Model Whitelists & Guardrail Constants
// ============================================================================

export const GROQ_BASE_URL = 'https://api.groq.com/openai/v1';
export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
export const OPENROUTER_FREE_MODEL = 'openrouter/free';

/**
 * STRICT GROQ FREE WHITELIST ONLY.
 * Any Groq model ID outside this exact tuple MUST be rejected at runtime before dispatch.
 */
export const GROQ_ALLOWED_FREE_MODELS = [
  'qwen/qwen3.8-27b',
  'openai/gpt-oss-20b',
  'openai/gpt-oss-120b',
] as const;

export type GroqAllowedFreeModel = (typeof GROQ_ALLOWED_FREE_MODELS)[number];

/**
 * Secondary explicit `:free` OpenRouter models used ONLY when `openrouter/free`
 * encounters an upstream HTTP 429 / 5xx error. Every entry strictly ends with `:free`.
 */
export const OPENROUTER_BACKUP_FREE_MODELS = [
  'nvidia/nemotron-3.5-lightning:free',
  'google/gemma-4-31b-it:free',
  'google/gemma-4-26b-a4b-it:free',
] as const;

export type OpenRouterStageKey = 'pass0' | 'extractor' | 'query' | 'judge';

export const OPENROUTER_STAGE_ENV_VARS = {
  pass0: 'OPENROUTER_PASS0_MODELS',
  extractor: 'OPENROUTER_EXTRACTOR_MODELS',
  query: 'OPENROUTER_QUERY_MODELS',
  judge: 'OPENROUTER_JUDGE_MODELS',
} as const satisfies Record<OpenRouterStageKey, string>;

/**
 * Default OpenRouter-First per-stage model chains (ordered primary -> fallbacks).
 * Overridden via `OPENROUTER_PASS0_MODELS`, `OPENROUTER_EXTRACTOR_MODELS`,
 * `OPENROUTER_QUERY_MODELS`, and `OPENROUTER_JUDGE_MODELS`.
 */
export const OPENROUTER_DEFAULT_STAGE_MODELS = {
  pass0: [
    'google/gemini-2.5-flash',
    'qwen/qwen-2.5-72b-instruct',
    OPENROUTER_FREE_MODEL,
  ],
  extractor: [
    'google/gemini-2.5-flash',
    'deepseek/deepseek-chat',
    'qwen/qwen-2.5-72b-instruct',
    OPENROUTER_FREE_MODEL,
  ],
  query: [
    'google/gemini-2.5-flash',
    'qwen/qwen-2.5-7b-instruct',
    OPENROUTER_FREE_MODEL,
  ],
  judge: [
    'google/gemini-2.5-flash',
    'qwen/qwen-2.5-72b-instruct',
    'meta-llama/llama-3.3-70b-instruct',
    OPENROUTER_FREE_MODEL,
  ],
} as const satisfies Record<OpenRouterStageKey, readonly string[]>;

export const AGENT_MODELS = {
  documentAnalyzer: 'qwen/qwen3.8-27b',
  searchQueryRouter: 'openai/gpt-oss-20b',
  qualityGateScorer: 'openai/gpt-oss-120b',
} as const satisfies Record<string, GroqAllowedFreeModel>;

/** Failover guard: route directly to OpenRouter when input + output > 5,500 tokens (protects legacy Groq 8k TPM). */
export const GROQ_SAFE_TOKEN_CEILING = 5500;

/** Default global concurrency limit coordinating Pass 1 and Pass 2 LLM calls. */
export const DEFAULT_MAX_GLOBAL_CONCURRENCY = 3;

/** Per-model Circuit Breaker bounds (60s-180s cooldown on 429 or repeated 5xx). */
export const CIRCUIT_BREAKER_MIN_COOLDOWN_MS = 60_000;
export const CIRCUIT_BREAKER_MAX_COOLDOWN_MS = 180_000;
export const CIRCUIT_BREAKER_5XX_THRESHOLD = 2;

/** Free-tier semantic chunker bounds (protects legacy Groq 8k TPM per request). */
export const CHUNK_MIN_TARGET_TOKENS = 2500;
export const CHUNK_MAX_TARGET_TOKENS = 3200;
export const CHUNK_HARD_MAX_TOKENS = 3500;
export const CHUNK_DEFAULT_OVERLAP_TOKENS = 150;

/** Search query router concurrency bound (protects Groq 30 RPM free limit). */
export const ROUTER_MAX_CONCURRENCY = 3;

/** Strict minimum candidate video match score on 0-100 scale. */
export const MIN_MATCH_SCORE = 80;

// ============================================================================
// Track 1 — Unified OpenRouter-First AI Gateway Contracts (src/services/ai/freeAiGateway.ts)
// ============================================================================

export type AiAgentName =
  | 'documentAnalyzer'
  | 'searchQueryRouter'
  | 'qualityGateScorer'
  | 'orchestrator';

export type AiStageName =
  | 'DOCUMENT_ANALYSIS'
  | 'QUERY_GENERATION'
  | 'QUALITY_GATE_SCORING'
  | 'ORCHESTRATION'
  | 'PASS_0_CONTEXT_LOCK'
  | 'PASS_1_PAGE_CURRICULUM'
  | 'STRICT_QUALITY_GATE';

export type AiProviderName = 'groq' | 'openrouter';

export type SupportedScriptLanguage = 'en' | 'ar' | 'ru' | 'mixed';

export type GatewayFallbackReason =
  | 'TOKEN_LIMIT_GUARD'
  | 'GROQ_KEY_MISSING'
  | 'OPENROUTER_MODEL_FALLBACK'
  | 'CIRCUIT_BREAKER_SKIP'
  | 'HTTP_429'
  | 'HTTP_413'
  | 'HTTP_5XX'
  | 'GROQ_REQUEST_FAILED';

export interface GatewayChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface GatewayTelemetryEvent {
  stage: AiStageName | string;
  agent: AiAgentName;
  provider: AiProviderName;
  model: string;
  fallbackUsed: boolean;
  estimatedTokens: number;
  latencyMs: number;
  fallbackReason?: GatewayFallbackReason;
  repairUsed?: boolean;
  retryAfterMs?: number;
}

export interface GatewayJsonRequest<T = unknown> {
  agent: AiAgentName;
  stage?: AiStageName | string;
  /** Optional legacy Groq model ID (used only when OPENROUTER_API_KEY is absent; must be in GROQ_ALLOWED_FREE_MODELS when AI_ENFORCE_FREE_ONLY=true). */
  primaryModel?: string;
  /** Optional explicit OpenRouter primary model override (prepended to stage chain). */
  openRouterModel?: string;
  /** Optional explicit OpenRouter fallback chain override for this request. */
  openRouterModels?: readonly string[];
  messages: GatewayChatMessage[];
  /** Expected max completion tokens (used in token estimation & wire max_tokens). Defaults to 1400. */
  maxOutputTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  /**
   * Optional schema/shape validator applied after JSON.parse.
   * Throwing an Error inside `validate` triggers the gateway's 1 automatic JSON repair retry.
   */
  validate?: (parsed: unknown) => T;
}

export interface GatewayJsonResponse<T = unknown> {
  data: T;
  rawText: string;
  telemetry: GatewayTelemetryEvent;
}

export type AiGatewayErrorCode =
  | 'AI_NON_FREE_MODEL_BLOCKED'
  | 'AI_API_KEY_MISSING'
  | 'AI_QUOTA_EXCEEDED'
  | 'AI_JSON_PARSE_FAILED'
  | 'AI_UPSTREAM_ERROR'
  | 'AI_TIMEOUT';

export class AiGatewayError extends Error {
  public readonly code: AiGatewayErrorCode;
  public readonly status?: number;
  public readonly provider?: AiProviderName;

  constructor(
    code: AiGatewayErrorCode,
    message: string,
    options?: { status?: number; provider?: AiProviderName },
  ) {
    super(message);
    this.name =
      code === 'AI_QUOTA_EXCEEDED'
        ? 'AiQuotaError'
        : code === 'AI_NON_FREE_MODEL_BLOCKED'
          ? 'FreeModelViolationError'
          : 'AiAnalysisError';
    this.code = code;
    this.status = options?.status;
    this.provider = options?.provider;
  }
}

export interface AiGatewayOptions {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  nowImpl?: () => number;
  onTelemetry?: (event: GatewayTelemetryEvent) => void;
  groqBaseUrl?: string;
  openRouterBaseUrl?: string;
  openRouterBackupModels?: readonly string[];
  enforceFreeOnly?: boolean;
  maxGlobalConcurrency?: number;
  circuitBreakerMinCooldownMs?: number;
  circuitBreakerMaxCooldownMs?: number;
  circuitBreaker5xxThreshold?: number;
  defaultTimeoutMs?: number;
  maxRetryAfterWaitMs?: number;
}

export interface AiGatewayClient {
  completeJson<T = unknown>(request: GatewayJsonRequest<T>): Promise<GatewayJsonResponse<T>>;
  isConfigured(): { groq: boolean; openrouter: boolean; any: boolean };
}

// ============================================================================
// Track 2 — UTF-8 Document Extractor & Chunker Contracts (src/services/ai/chunker.ts)
// ============================================================================

export interface ChunkPageInput {
  pageNumber: number; // 1-based page number
  text: string;
}

export interface ChunkingOptions {
  /** Minimum target tokens per full chunk (default: 2500). */
  minTargetTokens?: number;
  /** Maximum target tokens per chunk including overlap (default: 3200, strictly < 3500). */
  maxTargetTokens?: number;
  /** Overlap tokens carried from the tail of the previous chunk (default: 150). */
  overlapTokens?: number;
}

export interface DocumentChunk {
  chunkIndex: number; // 0-based
  totalChunks: number;
  text: string; // Clean UTF-8 NFC text (includes overlap prefix for chunkIndex > 0)
  estimatedTokens: number; // Deterministic token estimate (< 3500)
  overlapTokens: number;
  charCount: number;
  pageNumbers: number[]; // Exact 1-based page numbers covered by this chunk
  primaryPageNumber: number; // 1-based primary page anchor
  detectedScript: SupportedScriptLanguage;
}

export interface ChunkedDocumentResult {
  normalizedText: string;
  detectedLanguage: ContentLanguage; // 'en' | 'ar' | 'mixed'
  detectedScript: SupportedScriptLanguage; // 'en' | 'ar' | 'ru' | 'mixed'
  totalEstimatedTokens: number;
  chunks: DocumentChunk[];
  pageDiagnostics: PageExtractionDiagnostic[];
}

// ============================================================================
// Track 3 — 3 Specialized Analysis Agents Contracts (src/services/ai/agents/*)
// ============================================================================

/** Agent 1 (qwen/qwen3.8-27b): Extracted & merged concept across document chunks. */
export interface ExtractedConcept {
  conceptId: string; // e.g. "p1_u1"
  pageNumber: number; // 1-based source page number
  orderIndex: number; // 1-based sequential order within page
  title: string;
  summary: string;
  keyTerms: string[];
  keyTermsEnglish: string[];
  mainTopic?: string;
}

export interface DocumentAnalyzerInput {
  title: string;
  chunks: DocumentChunk[];
  detectedLanguage?: ContentLanguage;
  observability?: {
    jobId?: string;
    documentId?: string;
  };
}

export interface DocumentAnalyzerOutput {
  summary: string;
  educationalCategory: string;
  detectedLanguage: ContentLanguage;
  detectedScript: SupportedScriptLanguage;
  difficulty: DifficultyLevel;
  mainTopicsByPage: Record<number, string[]>;
  concepts: ExtractedConcept[];
  failedChunkIndices: number[];
}

/** Agent 2 (openai/gpt-oss-20b): Search query routing matching 3-Way YouTube Pipeline contracts. */
export interface SearchQueryRouterInput {
  documentTitle: string;
  educationalCategory: string;
  detectedLanguage: ContentLanguage;
  targetLanguages: TargetLanguage[];
  concepts: ExtractedConcept[];
  maxConcurrency?: number; // Default ROUTER_MAX_CONCURRENCY = 3
}

export interface RoutedConceptQueries {
  conceptId: string;
  /** Exact SubTopicUnit consumed by Pathway 1 (YouTubeDataApiAdapter.discoverForSubTopicLanguage & assembleSequentialFeed). */
  subTopicUnit: SubTopicUnit;
  /** Exact SearchQuerySpec[] consumed by Pathway 2 & Pathway 3 (discoverMoreForAnalysis / discoverByQueries). */
  legacySearchQueries: SearchQuerySpec[];
}

export interface SearchQueryRouterOutput {
  routedUnits: RoutedConceptQueries[];
  /** Exact PageUnit[] ordered by (pageNumber ASC, orderIndex ASC) for ConceptExtractionOutput. */
  pages: PageUnit[];
  /** Concise 2-4 document-level SearchQuerySpec items for SourceAnalysis compatibility. */
  topSearchQueries: SearchQuerySpec[];
}

/** Agent 3 (openai/gpt-oss-120b): Strict 0-100 candidate quality-gate scorer (MIN_MATCH_SCORE = 80). */
export interface CandidateVideoForQualityGate {
  videoId: string;
  title: string;
  description: string;
  channelTitle: string;
  durationSeconds: number;
  language?: 'en' | 'ar' | 'ru';
}

export interface QualityGateConceptContext {
  title: string;
  summary: string;
  keyTerms?: string[];
  keyTermsEnglish?: string[];
}

export interface QualityGateScorerInput {
  concept: QualityGateConceptContext;
  candidates: CandidateVideoForQualityGate[];
  /** Minimum passing score on 0-100 scale. Defaults to MIN_MATCH_SCORE (80). */
  minMatchScore?: number;
}

export interface QualityGateEvaluation {
  videoId: string;
  score: number; // 0..100 integer
  passed: boolean; // score >= minMatchScore (80)
  matchedConcept: string;
  educationalSignal: number; // 0..1 normalized signal for BatchedRelevanceItem compatibility
  reasonShort: string;
}

export interface QualityGateScorerOutput {
  evaluations: QualityGateEvaluation[];
  accepted: QualityGateEvaluation[];
  rejected: QualityGateEvaluation[];
}

// ============================================================================
// Orchestrator Output Contract (src/services/ai/analysisOrchestrator.ts)
// ============================================================================

export interface FullDocumentAnalysisOutput {
  sequentialResult: ConceptExtractionOutput;
  sourceAnalysis: SourceAnalysis;
  educationalCategory: string;
  detectedScript: SupportedScriptLanguage;
  chunkCount: number;
}
