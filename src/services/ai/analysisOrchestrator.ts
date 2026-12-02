import {
  BatchedRelevanceItemSchema,
  SearchQuerySpecSchema,
  SourceAnalysisSchema,
} from '../../shared/contracts.js';
import { deriveLegacySourceAnalysisFromPages } from '../../shared/sequential-curation.js';
import { runDocumentAnalyzerAgent } from './agents/documentAnalyzerAgent.js';
import { runQualityGateScorerAgent } from './agents/qualityGateScorerAgent.js';
import { runSearchQueryRouterAgent } from './agents/searchQueryRouterAgent.js';
import { chunkDocumentPagesForFreeTier, normalizeUtf8Text } from './chunker.js';
import { defaultAiGateway } from './freeAiGateway.js';
import {
  type AiGatewayClient,
  type BatchedRelevanceItem,
  type CanonicalVideo,
  type ChunkingOptions,
  type ChunkPageInput,
  type ConceptExtractionOutput,
  type ContentLanguage,
  type DocumentChunk,
  type FullDocumentAnalysisOutput,
  MIN_MATCH_SCORE,
  type PageExtractionDiagnostic,
  type QualityGateScorerInput,
  type QualityGateScorerOutput,
  ROUTER_MAX_CONCURRENCY,
  type SearchQuerySpec,
  type SourceAnalysis,
  type TargetLanguage,
} from './types.js';

// ============================================================================
// Phase 2 — Analysis Orchestrator
// chunker -> DocumentAnalyzerAgent -> SearchQueryRouterAgent (+ QualityGateScorerAgent)
// Implements the AiAnalysisProvider contract consumed by server/modules/sessions.ts.
// ============================================================================

export interface AnalysisOrchestratorOptions {
  gateway?: AiGatewayClient;
  chunkOptions?: ChunkingOptions;
}

export interface AnalyzeDocumentInput {
  title: string;
  text?: string;
  pages?: ChunkPageInput[];
  targetLanguages?: TargetLanguage[];
  detectedLanguage?: ContentLanguage;
  observability?: { jobId?: string; documentId?: string };
}

interface PipelineResult {
  sequentialResult: ConceptExtractionOutput;
  educationalCategory: string;
  detectedScript: FullDocumentAnalysisOutput['detectedScript'];
  detectedLanguage: ContentLanguage;
  topSearchQueries: SearchQuerySpec[];
  chunkCount: number;
}

const MAX_RELEVANCE_CANDIDATES = 20;

function isQuotaLike(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as { code?: unknown }).code;
  return err.name === 'AiQuotaError' || err.message === 'AI_QUOTA_EXCEEDED' || code === 'AI_QUOTA_EXCEEDED';
}

/**
 * Normalizes any thrown value into the error shapes `server/modules/sessions.ts` classifies:
 * `AiQuotaError` / `AI_QUOTA_EXCEEDED` and `AiAnalysisError` / `AI_ANALYSIS_FAILED: ...`.
 */
export function toPipelineError(err: unknown): Error {
  if (isQuotaLike(err)) {
    const quota = new Error('AI_QUOTA_EXCEEDED');
    quota.name = 'AiQuotaError';
    return quota;
  }
  const raw = err instanceof Error ? err.message : String(err ?? 'unknown_error');
  const detail = raw.replace(/^AI_ANALYSIS_FAILED:\s*/, '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const failure = new Error(`AI_ANALYSIS_FAILED: ${detail || 'unknown_error'}`);
  failure.name = 'AiAnalysisError';
  return failure;
}

function analysisError(detail: string): Error {
  const err = new Error(`AI_ANALYSIS_FAILED: ${detail}`);
  err.name = 'AiAnalysisError';
  return err;
}

function normalizeInputPages(pages: ChunkPageInput[]): Array<{ pageNumber: number; charCount: number }> {
  const seen = new Map<number, number>();
  pages.forEach((page, index) => {
    const pageNumber =
      Number.isInteger(page.pageNumber) && page.pageNumber >= 1 ? page.pageNumber : index + 1;
    const text = normalizeUtf8Text(page.text ?? '');
    seen.set(pageNumber, (seen.get(pageNumber) ?? 0) + text.length);
  });
  return [...seen.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([pageNumber, charCount]) => ({ pageNumber, charCount }));
}

export class AnalysisOrchestrator {
  private readonly gateway: AiGatewayClient;
  private readonly chunkOptions?: ChunkingOptions;

  constructor(options: AnalysisOrchestratorOptions = {}) {
    this.gateway = options.gateway ?? defaultAiGateway;
    this.chunkOptions = options.chunkOptions;
  }

  // --------------------------------------------------------------------------
  // Core pipeline
  // --------------------------------------------------------------------------

  private async runPipeline(input: {
    title: string;
    pages: ChunkPageInput[];
    targetLanguages?: TargetLanguage[];
    detectedLanguage?: ContentLanguage;
    observability?: { jobId?: string; documentId?: string };
  }): Promise<PipelineResult> {
    if (!Array.isArray(input.pages) || input.pages.length === 0) {
      throw analysisError('empty_pages');
    }

    try {
      const chunked = chunkDocumentPagesForFreeTier(input.pages, this.chunkOptions);
      if (chunked.chunks.length === 0) {
        throw analysisError('no_extractable_text');
      }

      const analyzerOut = await runDocumentAnalyzerAgent(
        {
          title: input.title,
          chunks: chunked.chunks,
          detectedLanguage: input.detectedLanguage ?? chunked.detectedLanguage,
          observability: input.observability,
        },
        this.gateway,
      );

      const routerOut = await runSearchQueryRouterAgent(
        {
          documentTitle: input.title,
          educationalCategory: analyzerOut.educationalCategory,
          detectedLanguage: analyzerOut.detectedLanguage,
          targetLanguages: input.targetLanguages ?? ['ar', 'en'],
          concepts: analyzerOut.concepts,
          maxConcurrency: ROUTER_MAX_CONCURRENCY,
        },
        this.gateway,
      );

      const pageDiagnostics = this.buildPageDiagnostics({
        inputPages: input.pages,
        chunks: chunked.chunks,
        chunkerDiagnostics: chunked.pageDiagnostics,
        failedChunkIndices: analyzerOut.failedChunkIndices,
        subTopicCountByPage: new Map(routerOut.pages.map((p) => [p.pageNumber, p.subTopics.length])),
      });

      return {
        sequentialResult: {
          summary: analyzerOut.summary,
          difficulty: analyzerOut.difficulty,
          pages: routerOut.pages,
          pageDiagnostics,
        },
        educationalCategory: analyzerOut.educationalCategory,
        detectedScript: analyzerOut.detectedScript,
        detectedLanguage: analyzerOut.detectedLanguage,
        topSearchQueries: routerOut.topSearchQueries,
        chunkCount: chunked.chunks.length,
      };
    } catch (err) {
      throw toPipelineError(err);
    }
  }

  private buildPageDiagnostics(params: {
    inputPages: ChunkPageInput[];
    chunks: DocumentChunk[];
    chunkerDiagnostics: PageExtractionDiagnostic[];
    failedChunkIndices: number[];
    subTopicCountByPage: Map<number, number>;
  }): PageExtractionDiagnostic[] {
    const failed = new Set(params.failedChunkIndices);
    const chunkerByPage = new Map(params.chunkerDiagnostics.map((d) => [d.pageNumber, d]));
    const diagnostics: PageExtractionDiagnostic[] = [];

    for (const { pageNumber, charCount } of normalizeInputPages(params.inputPages)) {
      const empty = chunkerByPage.get(pageNumber);
      if (empty && empty.status === 'EMPTY') {
        diagnostics.push({ ...empty });
        continue;
      }

      const subTopicCount = params.subTopicCountByPage.get(pageNumber) ?? 0;
      if (subTopicCount > 0) {
        diagnostics.push({ pageNumber, status: 'EXTRACTED', charCount, subTopicCount });
        continue;
      }

      const covering = params.chunks.filter((chunk) => chunk.pageNumbers.includes(pageNumber));
      const allFailed = covering.length > 0 && covering.every((chunk) => failed.has(chunk.chunkIndex));
      if (allFailed) {
        diagnostics.push({
          pageNumber,
          status: 'EXTRACTION_FAILED',
          charCount,
          subTopicCount: 0,
          reason: 'AI_CHUNK_ANALYSIS_FAILED',
        });
      } else {
        diagnostics.push({
          pageNumber,
          status: 'NO_EDUCATIONAL_CONTENT',
          charCount,
          subTopicCount: 0,
          reason: 'NO_TEACHABLE_CONCEPTS',
        });
      }
    }
    return diagnostics;
  }

  private buildSourceAnalysis(
    title: string,
    result: PipelineResult,
    detectedLanguage: ContentLanguage,
  ): SourceAnalysis {
    const derived = deriveLegacySourceAnalysisFromPages({
      title,
      pages: result.sequentialResult.pages,
      language: detectedLanguage,
      summary: result.sequentialResult.summary,
      difficulty: result.sequentialResult.difficulty,
    });

    const topQueries = result.topSearchQueries
      .map((q) => SearchQuerySpecSchema.safeParse(q))
      .flatMap((parsed) => (parsed.success ? [parsed.data] : []))
      .slice(0, 4);

    if (topQueries.length >= 2) {
      const overlaid = SourceAnalysisSchema.safeParse({ ...derived, searchQueries: topQueries });
      if (overlaid.success) return overlaid.data;
    }
    return SourceAnalysisSchema.parse(derived);
  }

  // --------------------------------------------------------------------------
  // Public helpers
  // --------------------------------------------------------------------------

  async analyzeDocument(input: AnalyzeDocumentInput): Promise<FullDocumentAnalysisOutput> {
    const pages: ChunkPageInput[] =
      input.pages && input.pages.length > 0
        ? input.pages
        : typeof input.text === 'string' && input.text.trim().length > 0
          ? [{ pageNumber: 1, text: input.text }]
          : [];

    const result = await this.runPipeline({
      title: input.title,
      pages,
      targetLanguages: input.targetLanguages,
      detectedLanguage: input.detectedLanguage,
      observability: input.observability,
    });

    let sourceAnalysis: SourceAnalysis;
    try {
      sourceAnalysis = this.buildSourceAnalysis(
        input.title,
        result,
        input.detectedLanguage ?? result.detectedLanguage,
      );
    } catch (err) {
      throw toPipelineError(err);
    }

    return {
      sequentialResult: result.sequentialResult,
      sourceAnalysis,
      educationalCategory: result.educationalCategory,
      detectedScript: result.detectedScript,
      chunkCount: result.chunkCount,
    };
  }

  async analyzePagesSequentially(input: {
    title: string;
    pages: Array<{ pageNumber: number; text: string }>;
    targetLanguages: TargetLanguage[];
    detectedLanguage: ContentLanguage;
    observability?: { jobId?: string; documentId?: string };
  }): Promise<ConceptExtractionOutput> {
    const result = await this.runPipeline({
      title: input.title,
      pages: input.pages,
      targetLanguages: input.targetLanguages,
      detectedLanguage: input.detectedLanguage,
      observability: input.observability,
    });
    return result.sequentialResult;
  }

  async analyzeSource(input: {
    title: string;
    text: string;
    detectedLanguage: ContentLanguage;
  }): Promise<SourceAnalysis> {
    const full = await this.analyzeDocument({
      title: input.title,
      pages: [{ pageNumber: 1, text: input.text }],
      detectedLanguage: input.detectedLanguage,
    });
    return full.sourceAnalysis;
  }

  async evaluateQualityGate(input: QualityGateScorerInput): Promise<QualityGateScorerOutput> {
    return runQualityGateScorerAgent({ ...input, minMatchScore: input.minMatchScore ?? MIN_MATCH_SCORE }, this.gateway);
  }

  /**
   * Strict quality-gate relevance: only candidates scoring >= MIN_MATCH_SCORE (80) are returned.
   * Any failure resolves to an empty Map so deterministic ranking continues (DEC-042).
   */
  async scoreCandidateRelevance(input: {
    analysis: SourceAnalysis;
    candidates: CanonicalVideo[];
  }): Promise<Map<string, BatchedRelevanceItem>> {
    const result = new Map<string, BatchedRelevanceItem>();
    if (input.candidates.length === 0 || !this.gateway.isConfigured().any) return result;

    try {
      const candidates = input.candidates.slice(0, MAX_RELEVANCE_CANDIDATES).map((c) => ({
        videoId: c.externalVideoId,
        title: c.title,
        description: c.description,
        channelTitle: c.channelTitle,
        durationSeconds: c.durationSeconds,
        language: c.language,
      }));

      const output = await this.evaluateQualityGate({
        concept: {
          title: input.analysis.topic,
          summary: input.analysis.summary,
          keyTerms: input.analysis.concepts,
          keyTermsEnglish: input.analysis.keywords,
        },
        candidates,
        minMatchScore: MIN_MATCH_SCORE,
      });

      for (const ev of output.accepted) {
        if (!ev.passed || ev.score < MIN_MATCH_SCORE) continue;
        const parsed = BatchedRelevanceItemSchema.safeParse({
          videoId: ev.videoId,
          relevanceScore: Number((ev.score / 100).toFixed(4)),
          matchedConcept: (ev.matchedConcept.trim() || input.analysis.topic).slice(0, 80),
          educationalSignal: ev.educationalSignal,
          reasonShort: (ev.reasonShort.trim() || 'Passed the strict relevance quality gate.').slice(0, 180),
        });
        if (parsed.success) result.set(parsed.data.videoId, parsed.data);
      }
    } catch {
      return new Map<string, BatchedRelevanceItem>();
    }
    return result;
  }
}

export function createAnalysisOrchestrator(options?: AnalysisOrchestratorOptions): AnalysisOrchestrator {
  return new AnalysisOrchestrator(options);
}

export const defaultAnalysisOrchestrator: AnalysisOrchestrator = new AnalysisOrchestrator();
