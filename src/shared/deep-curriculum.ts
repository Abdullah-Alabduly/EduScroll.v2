import { z } from 'zod';
import {
  type CanonicalVideo,
  normalizeTextNFC,
} from './contracts.ts';
import {
  enrichAmbiguousConceptTitle,
  evaluateOffTopicContent,
  hasEducationalIntent,
  hasSpecificConceptMatch,
  sanitizeConceptTitle,
  simplifyAcademicHeadingToQueries,
  VERTICAL_SHORTS_PRIORITY_BONUS,
} from './sequential-curation.ts';
import { resolveVideoIsVertical } from './video-orientation.ts';

// ============================================================================
// Deep Feature Upgrade — Shared Data Contracts & Pure Logic
// 1. DocumentContextProfile (Global Domain & Tech-Stack Lock)
// 2. PageCurriculum & SubConceptNode (Hierarchical Page-by-Page Curriculum)
// 3. ProgressiveFeedState (Live Reactive Reels Store)
// 4. Context-Anchored Query Generation (ar / en / ru)
// 5. Strict Quality Gate (MIN_MATCH_SCORE = 80 + 3 Hard Rejection Rules)
// 6. Scroll-Stable Live Reels Appender (strictly after currentIndex)
// ============================================================================

export type SupportedTargetLanguage = 'ar' | 'en' | 'ru';

export const SUPPORTED_TARGET_LANGUAGES = ['ar', 'en', 'ru'] as const;

export const STRICT_MIN_MATCH_SCORE = 80;
export const FALLBACK_MIN_MATCH_SCORE = 75;

export function isFallbackVideoProvider(provider?: string | null): boolean {
  return Boolean(provider && provider !== 'YOUTUBE');
}

export const SupportedTargetLanguageSchema = z.enum(['ar', 'en', 'ru']);

export interface DocumentContextProfile {
  sourceDocumentLanguage: SupportedTargetLanguage;
  userTargetLanguage: SupportedTargetLanguage;
  primaryDomain: string;
  techStackOrFramework: string[];
  requiredContextAnchors: string[];
  forbiddenDriftTerms: string[];
  documentSummary: string;
}

export const DocumentContextProfileSchema = z.object({
  sourceDocumentLanguage: SupportedTargetLanguageSchema,
  userTargetLanguage: SupportedTargetLanguageSchema,
  primaryDomain: z.string().trim().min(2).max(120),
  techStackOrFramework: z.array(z.string().trim().min(1).max(80)).max(12),
  requiredContextAnchors: z.array(z.string().trim().min(1).max(80)).max(12),
  forbiddenDriftTerms: z.array(z.string().trim().min(1).max(80)).max(24),
  documentSummary: z.string().trim().min(10).max(600),
});

export interface SubConceptNode {
  id: string;
  pageNumber: number;
  orderInPage: number;
  title: string;
  explanation: string;
  keyFactsFromPdf: string[];
  isMainConcept: boolean;
  /** Optional canonical English technical identifiers preserved for cross-lingual search */
  technicalTerms?: string[];
  /** Optional AI-generated queries in userTargetLanguage */
  searchQueries?: string[];
  // Backward-compatible extensions:
  searchableConceptEn?: string;
  searchableConceptAr?: string;
  conceptCriteriaForJudge?: string;
  searchQueriesByLang?: {
    en: string[];
    ar: string[];
  };
}

export interface PageCurriculum {
  pageNumber: number;
  mainConcept: {
    title: string;
    summary: string;
  };
  subConcepts: SubConceptNode[];
}

export type QualityGateRejectionReason =
  | 'CONTEXT_DRIFT'
  | 'WRONG_LANGUAGE'
  | 'SUPERFICIAL_MISMATCH'
  | 'BELOW_THRESHOLD';

export interface StrictQualityEvaluation {
  videoId: string;
  passed: boolean;
  score: number; // 0..100 integer; 0 on any hard rejection rule
  rejectionReason?: QualityGateRejectionReason;
  reasonShort: string;
  matchedFactCount: number;
  anchorHits: string[];
  driftHits: string[];
  isFallbackLanguage?: boolean;
}

export interface ProgressiveReelItem {
  id: string;
  youtubeVideoId: string;
  video: CanonicalVideo;
  pageNumber: number;
  orderInPage: number;
  mainConceptTitle: string;
  subConceptTitle: string;
  subConceptId: string;
  isMainConcept: boolean;
  matchScore: number; // 75..100 for fallback providers, 80..100 for YouTube
  targetLanguage: SupportedTargetLanguage;
  reasonShort: string;
  keyFactsFromPdf: string[];
  isFallbackLanguage?: boolean;
}

export type ProgressiveFeedStatus =
  | 'idle'
  | 'extracting_context'
  | 'streaming'
  | 'completed'
  | 'cancelled'
  | 'error';

export interface ProviderFailoverNotice {
  active: boolean;
  fromProvider: 'youtube' | 'dailymotion' | 'peertube' | 'wikimedia';
  toProvider?: 'youtube' | 'dailymotion' | 'peertube' | 'wikimedia';
  reason: string;
  timestamp: string;
}

export interface ProgressiveFeedState {
  status: ProgressiveFeedStatus;
  jobId: string | null;
  sessionId: string | null;
  sourceTitle: string;
  userTargetLanguage: SupportedTargetLanguage;
  contextProfile: DocumentContextProfile | null;
  totalPages: number;
  processedPages: number;
  totalSubConcepts: number;
  discoveredVideosCount: number;
  newlyAppendedCount: number;
  rejectedCount: number;
  feedItems: ProgressiveReelItem[];
  pages: PageCurriculum[];
  errorMessage: string | null;
  emptyReason?: string | null;
  diagnosticDetail?: string | null;
  providerFailoverNotice?: ProviderFailoverNotice | null;
}

export interface RawPageText {
  pageNumber: number;
  text: string;
}

export interface Pass1PageBatch {
  batchIndex: number;
  pages: RawPageText[];
  estimatedTokens: number;
}

export interface ProgressiveStreamEventMap {
  context_lock: {
    contextProfile: DocumentContextProfile;
    totalPages: number;
    skippedPages: number[];
  };
  page_extracted: {
    pageCurriculum: PageCurriculum;
    processedPages: number;
    totalPages: number;
  };
  candidate_rejected: {
    pageNumber: number;
    subConceptId: string;
    subConceptTitle: string;
    videoId: string;
    videoTitle: string;
    score: number;
    rejectionReason: QualityGateRejectionReason;
    reasonShort: string;
  };
  videos_discovered: {
    pageNumber: number;
    subConceptId: string;
    items: ProgressiveReelItem[];
  };
  provider_failover: {
    type:
      | 'youtube_circuit_opened'
      | 'provider_failover'
      | 'provider_circuit_opened'
      | 'provider_selected'
      | 'fallback_diagnostic';
    fromProvider?: 'youtube' | 'dailymotion' | 'peertube' | 'wikimedia';
    toProvider?: 'youtube' | 'dailymotion' | 'peertube' | 'wikimedia';
    winningProvider?: 'youtube' | 'dailymotion' | 'peertube' | 'wikimedia';
    provider?: 'youtube' | 'dailymotion' | 'peertube' | 'wikimedia';
    query?: string;
    rawCount?: number;
    acceptedCount?: number;
    droppedReasons?: Record<string, number>;
    reason?: string;
    detail?: string;
    timestamp: string;
  };
  page_completed: {
    pageNumber: number;
    processedPages: number;
    totalPages: number;
  };
  completed: {
    totalPages: number;
    processedPages: number;
    totalSubConcepts: number;
    discoveredVideosCount: number;
    rejectedCount: number;
    emptyReason?: string | null;
    diagnosticDetail?: string | null;
  };
  error: {
    message: string;
  };
}

// ============================================================================
// 1. UTF-8 Script & Language Detection (ar / en / ru)
// ============================================================================

export function analyzeScriptRatios(text: string): {
  arabicCount: number;
  cyrillicCount: number;
  latinCount: number;
  totalLetters: number;
  arabicRatio: number;
  cyrillicRatio: number;
  latinRatio: number;
} {
  const arabicCount = (text.match(/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/g) ?? []).length;
  const cyrillicCount = (text.match(/[\u0400-\u04FF]/g) ?? []).length;
  const latinCount = (text.match(/[A-Za-z]/g) ?? []).length;
  const totalLetters = arabicCount + cyrillicCount + latinCount;
  if (totalLetters === 0) {
    return {
      arabicCount: 0,
      cyrillicCount: 0,
      latinCount: 0,
      totalLetters: 0,
      arabicRatio: 0,
      cyrillicRatio: 0,
      latinRatio: 0,
    };
  }
  return {
    arabicCount,
    cyrillicCount,
    latinCount,
    totalLetters,
    arabicRatio: arabicCount / totalLetters,
    cyrillicRatio: cyrillicCount / totalLetters,
    latinRatio: latinCount / totalLetters,
  };
}

export function detectDocumentLanguage(text: string): SupportedTargetLanguage {
  const ratios = analyzeScriptRatios(text);
  if (ratios.totalLetters === 0) return 'en';
  if (ratios.arabicRatio >= 0.35 && ratios.arabicCount >= ratios.cyrillicCount) return 'ar';
  if (ratios.cyrillicRatio >= 0.35 && ratios.cyrillicCount > ratios.arabicCount) return 'ru';
  return 'en';
}

export function estimateCompactTokens(text: string): number {
  const normalized = normalizeTextNFC(text);
  if (!normalized) return 0;
  const ratios = analyzeScriptRatios(normalized);
  const nonLetter = Math.max(0, normalized.length - ratios.totalLetters);
  const tokens =
    ratios.latinCount / 3.8 +
    (ratios.arabicCount + ratios.cyrillicCount) / 2.2 +
    nonLetter / 3.5;
  return Math.max(1, Math.ceil(tokens));
}

// ============================================================================
// 2. Cover / TOC / Empty Page Filtering & Token-Bounded Batching
// ============================================================================

const TOC_HEADER_PATTERN =
  /^(?:table\s+of\s+contents|contents|index|outline|agenda|references|bibliography|acknowledg(?:e)?ments|copyright|الفهرس|المحتويات|قائمة\s+المحتويات|المراجع|فهرس\s+المحتويات|содержание|оглавление|список\s+литературы)\b/i;

const DOTTED_LEADER_LINE = /\.{3,}\s*\d+\s*$/;

/**
 * Cleanly detects blank pages, pure cover pages, or pure Table-of-Contents pages
 * without discarding short technical slides that carry real conceptual definitions.
 */
export function isSkippableCoverOrTocPage(
  rawText: string,
  pageNumber: number,
  totalPages: number,
): { skip: boolean; reason?: 'EMPTY' | 'COVER_ONLY' | 'TOC_ONLY' } {
  const text = normalizeTextNFC(rawText);
  const compactChars = text.replace(/\s+/g, '').length;
  if (compactChars < 35) {
    return { skip: true, reason: 'EMPTY' };
  }

  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    return { skip: true, reason: 'EMPTY' };
  }

  // Pure Table of Contents detection: TOC heading + mostly dotted page-number lines or numbered short entries
  const firstLine = lines[0] ?? '';
  const dottedLines = lines.filter((l) => DOTTED_LEADER_LINE.test(l)).length;
  const pageNumTrailingLines = lines.filter((l) => /\s+\d{1,3}$/.test(l) && l.length < 95).length;
  if (
    dottedLines >= 3 &&
    dottedLines / lines.length >= 0.45
  ) {
    return { skip: true, reason: 'TOC_ONLY' };
  }
  if (
    TOC_HEADER_PATTERN.test(firstLine) &&
    (dottedLines >= 2 || (lines.length >= 4 && pageNumTrailingLines / lines.length >= 0.55))
  ) {
    return { skip: true, reason: 'TOC_ONLY' };
  }

  // Cover-only page detection (only on page 1 of multi-page PDFs with very little prose)
  if (pageNumber === 1 && totalPages >= 3) {
    const hasSentenceProse = /[.!?؟。]\s+\S/.test(text) || text.length >= 320;
    const looksLikeCoverMeta =
      /\b(?:chapter|lecture|edition|university|professor|instructor|author|presented\s+by|copyright|all\s+rights\s+reserved|جامعة|كلية|المحاضرة|إعداد|تأليف|университет|лекция|автор)\b/i.test(
        text,
      );
    if (!hasSentenceProse && lines.length <= 8 && (looksLikeCoverMeta || compactChars < 130)) {
      return { skip: true, reason: 'COVER_ONLY' };
    }
  }

  return { skip: false };
}

/**
 * Builds the compact Pass 0 input from the first 2-3 pages + sampled headings across the PDF,
 * strictly staying below `maxTokens` (< 3,000 tokens).
 */
export function buildPass0SampleText(
  pages: RawPageText[],
  maxTokens: number = 2400,
): string {
  const ordered = [...pages]
    .map((p) => ({ pageNumber: p.pageNumber, text: normalizeTextNFC(p.text) }))
    .filter((p) => p.text.length > 0)
    .sort((a, b) => a.pageNumber - b.pageNumber);

  if (ordered.length === 0) return '';

  const parts: string[] = [];
  let usedTokens = 0;

  // First 3 meaningful pages (trimmed if dense)
  const introPages = ordered.slice(0, 3);
  const introBudget = Math.floor(maxTokens * 0.72);
  const perIntroPageBudget = Math.max(250, Math.floor(introBudget / Math.max(1, introPages.length)));

  for (const page of introPages) {
    const trimmed = trimTextToTokenBudget(page.text, perIntroPageBudget);
    const block = `[PAGE ${page.pageNumber}]\n${trimmed}`;
    const t = estimateCompactTokens(block);
    if (usedTokens + t <= maxTokens) {
      parts.push(block);
      usedTokens += t;
    }
  }

  // Sampled headings & opening lines from remaining pages across the document
  const remaining = ordered.slice(3);
  if (remaining.length > 0 && usedTokens < maxTokens - 120) {
    const headingLines: string[] = [];
    const step = Math.max(1, Math.floor(remaining.length / 12));
    for (let i = 0; i < remaining.length; i += step) {
      const page = remaining[i]!;
      const candidates = page.text
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length >= 4 && l.length <= 120)
        .slice(0, 3);
      if (candidates.length > 0) {
        headingLines.push(`Page ${page.pageNumber}: ${candidates.join(' | ')}`);
      }
    }
    if (headingLines.length > 0) {
      const headingBlock = trimTextToTokenBudget(
        `[SAMPLED HEADINGS]\n${headingLines.join('\n')}`,
        Math.max(100, maxTokens - usedTokens),
      );
      parts.push(headingBlock);
    }
  }

  return parts.join('\n\n');
}

export function trimTextToTokenBudget(text: string, maxTokens: number): string {
  const normalized = normalizeTextNFC(text);
  if (estimateCompactTokens(normalized) <= maxTokens) return normalized;

  const words = normalized.split(/\s+/);
  let low = 1;
  let high = words.length;
  let best = words[0]?.slice(0, 120) ?? '';
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const slice = words.slice(0, mid).join(' ');
    if (estimateCompactTokens(slice) <= maxTokens) {
      best = slice;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
}

/**
 * Splits a single dense page into sub-chunks keeping the exact same `pageNumber`,
 * each strictly under `maxTokensPerChunk`.
 */
export function subChunkDensePage(
  page: RawPageText,
  maxTokensPerChunk: number = 2600,
): RawPageText[] {
  const text = normalizeTextNFC(page.text);
  if (!text) return [];
  if (estimateCompactTokens(text) <= maxTokensPerChunk) {
    return [{ pageNumber: page.pageNumber, text }];
  }

  const paragraphs = text.split(/\n{2,}/).filter((p) => p.trim().length > 0);
  const chunks: RawPageText[] = [];
  let buffer = '';

  const flush = () => {
    if (buffer.trim()) {
      chunks.push({ pageNumber: page.pageNumber, text: buffer.trim() });
      buffer = '';
    }
  };

  for (const para of paragraphs) {
    if (estimateCompactTokens(para) > maxTokensPerChunk) {
      flush();
      const sentences = para.split(/(?<=[.!?؟。])\s+/);
      let sBuf = '';
      for (const sentence of sentences) {
        const candidate = sBuf ? `${sBuf} ${sentence}` : sentence;
        if (estimateCompactTokens(candidate) > maxTokensPerChunk && sBuf) {
          chunks.push({ pageNumber: page.pageNumber, text: sBuf.trim() });
          sBuf = trimTextToTokenBudget(sentence, maxTokensPerChunk);
        } else {
          sBuf = candidate;
        }
      }
      if (sBuf.trim()) {
        chunks.push({ pageNumber: page.pageNumber, text: trimTextToTokenBudget(sBuf, maxTokensPerChunk) });
      }
      continue;
    }

    const candidate = buffer ? `${buffer}\n\n${para}` : para;
    if (estimateCompactTokens(candidate) > maxTokensPerChunk && buffer) {
      flush();
      buffer = para;
    } else {
      buffer = candidate;
    }
  }
  flush();
  return chunks;
}

/**
 * Groups pages into Pass 1 batches of 1-2 pages each (strictly < 3,200 tokens per AI call).
 * Page 1 is always emitted alone as batch 0 so video discovery starts with minimum latency.
 */
export function groupPagesForPass1Batches(
  pages: RawPageText[],
  maxTokensPerCall: number = 2800,
): { batches: Pass1PageBatch[]; skippedPages: number[] } {
  const ordered = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const totalPages = ordered.length;
  const skippedPages: number[] = [];
  const meaningful: RawPageText[] = [];

  for (const page of ordered) {
    const check = isSkippableCoverOrTocPage(page.text, page.pageNumber, totalPages);
    if (check.skip) {
      skippedPages.push(page.pageNumber);
      continue;
    }
    meaningful.push({ pageNumber: page.pageNumber, text: normalizeTextNFC(page.text) });
  }

  // If every page looked skippable (e.g. tiny 1-page sample), keep non-empty pages
  const workingPages =
    meaningful.length > 0
      ? meaningful
      : ordered
          .map((p) => ({ pageNumber: p.pageNumber, text: normalizeTextNFC(p.text) }))
          .filter((p) => p.text.replace(/\s+/g, '').length > 0);

  const batches: Pass1PageBatch[] = [];
  let i = 0;

  while (i < workingPages.length) {
    const current = workingPages[i]!;
    const subChunks = subChunkDensePage(current, maxTokensPerCall);

    // First meaningful page OR multi-chunk dense page always runs solo for fast Page-1 streaming
    if (batches.length === 0 || subChunks.length > 1) {
      for (const sc of subChunks) {
        batches.push({
          batchIndex: batches.length,
          pages: [sc],
          estimatedTokens: estimateCompactTokens(sc.text),
        });
      }
      i += 1;
      continue;
    }

    const single = subChunks[0]!;
    const singleTokens = estimateCompactTokens(single.text);
    const next = workingPages[i + 1];
    if (next) {
      const nextSub = subChunkDensePage(next, maxTokensPerCall);
      if (nextSub.length === 1) {
        const nextTokens = estimateCompactTokens(nextSub[0]!.text);
        if (singleTokens + nextTokens + 80 <= maxTokensPerCall) {
          batches.push({
            batchIndex: batches.length,
            pages: [single, nextSub[0]!],
            estimatedTokens: singleTokens + nextTokens,
          });
          i += 2;
          continue;
        }
      }
    }

    batches.push({
      batchIndex: batches.length,
      pages: [single],
      estimatedTokens: singleTokens,
    });
    i += 1;
  }

  return { batches, skippedPages };
}

// ============================================================================
// 3. Domain-Specific Tech-Stack Drift Dictionary & Profile Normalization
// ============================================================================

interface EcosystemRule {
  id: string;
  matchers: RegExp[];
  canonicalAnchors: string[];
  competingStacks: string[];
}

const ECOSYSTEM_DRIFT_RULES: EcosystemRule[] = [
  {
    id: 'dotnet',
    matchers: [/\basp\.?net\b/i, /\b\.net\b/i, /\bc#\b/i, /\brazor\b/i, /\bentity\s+framework\b/i, /\bblazor\b/i],
    canonicalAnchors: ['ASP.NET Core', '.NET', 'C#'],
    competingStacks: ['PHP', 'Laravel', 'Symfony', 'Django', 'Flask', 'Spring Boot', 'Ruby on Rails', 'CodeIgniter', 'Express.js', 'NestJS'],
  },
  {
    id: 'laravel_php',
    matchers: [/\blaravel\b/i, /\bphp\b/i, /\bsymfony\b/i, /\beloquent\b/i, /\bblade\b/i],
    canonicalAnchors: ['Laravel', 'PHP'],
    competingStacks: ['ASP.NET', '.NET', 'Django', 'Flask', 'Spring Boot', 'Ruby on Rails', 'Express.js'],
  },
  {
    id: 'django_python',
    matchers: [/\bdjango\b/i, /\bfastapi\b/i, /\bflask\b/i],
    canonicalAnchors: ['Python', 'Django'],
    competingStacks: ['ASP.NET', '.NET', 'Laravel', 'PHP', 'Spring Boot', 'Ruby on Rails', 'Express.js'],
  },
  {
    id: 'spring_java',
    matchers: [/\bspring\s+boot\b/i, /\bspring\s+mvc\b/i, /\bhibernate\b/i, /\bjakarta\s+ee\b/i],
    canonicalAnchors: ['Spring Boot', 'Java'],
    competingStacks: ['ASP.NET', '.NET', 'Laravel', 'PHP', 'Django', 'Ruby on Rails', 'Express.js'],
  },
  {
    id: 'react_js',
    matchers: [/\breact\b/i, /\bnext\.?js\b/i, /\bjsx\b/i, /\buseEffect\b/i],
    canonicalAnchors: ['React', 'JavaScript'],
    competingStacks: ['Angular', 'Vue.js', 'Svelte', 'Flutter', 'SwiftUI', 'Laravel'],
  },
  {
    id: 'angular_ts',
    matchers: [/\bangular\b/i, /\brxjs\b/i, /\bngmodule\b/i],
    canonicalAnchors: ['Angular', 'TypeScript'],
    competingStacks: ['React', 'Vue.js', 'Svelte', 'Laravel', 'Django'],
  },
  {
    id: 'flutter_dart',
    matchers: [/\bflutter\b/i, /\bdart\b/i],
    canonicalAnchors: ['Flutter', 'Dart'],
    competingStacks: ['React Native', 'SwiftUI', 'Jetpack Compose', 'Kotlin', 'Xamarin'],
  },
  {
    id: 'postgres_sql',
    matchers: [/\bpostgresql\b/i, /\bpostgres\b/i, /\bpl\/pgsql\b/i],
    canonicalAnchors: ['PostgreSQL', 'SQL'],
    competingStacks: ['MongoDB', 'Firebase Firestore', 'Redis', 'Cassandra'],
  },
  {
    id: 'vue_js',
    matchers: [/\bvue\.?js\b/i, /\bnuxt\b/i, /\bpinia\b/i, /\bvuex\b/i],
    canonicalAnchors: ['Vue.js', 'JavaScript'],
    competingStacks: ['React', 'Angular', 'Svelte', 'Laravel', 'Django'],
  },
  {
    id: 'node_express',
    matchers: [/\bnode\.?js\b/i, /\bexpress\.?js\b/i, /\bnestjs\b/i],
    canonicalAnchors: ['Node.js', 'JavaScript'],
    competingStacks: ['ASP.NET', '.NET', 'Laravel', 'PHP', 'Django', 'Spring Boot', 'Ruby on Rails'],
  },
  {
    id: 'python_ml',
    matchers: [/\bpytorch\b/i, /\btensorflow\b/i, /\bscikit-learn\b/i, /\bkeras\b/i],
    canonicalAnchors: ['Python', 'Machine Learning'],
    competingStacks: ['PHP', 'Laravel', 'Ruby on Rails', 'SwiftUI', 'ASP.NET'],
  },
];

function dedupeStringsCI(values: string[], maxCount: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const clean = normalizeTextNFC(raw).replace(/\s+/g, ' ').trim();
    if (clean.length < 2) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= maxCount) break;
  }
  return out;
}

/**
 * Keeps context anchors concise (<= 4 words, <= 38 chars) so injecting them into
 * YouTube search queries never turns queries into over-specific full sentences.
 */
export function sanitizeAnchorPhrase(raw: string): string {
  const clean = normalizeTextNFC(raw)
    .replace(/[|•·–—:;()[\]{}"""''`]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length < 2) return '';
  const words = clean.split(' ').filter(Boolean);
  const compact = words.slice(0, 4).join(' ');
  return compact.length <= 38 ? compact : words.slice(0, 3).join(' ').slice(0, 38).trim();
}

/**
 * Enriches a DocumentContextProfile with deterministic ecosystem drift terms
 * when a known technical framework/stack is present (e.g., ASP.NET Core -> forbids PHP/Laravel/Django).
 */
export function enrichDocumentContextProfile(
  profile: DocumentContextProfile,
  sampleText: string,
): DocumentContextProfile {
  const combined = `${profile.primaryDomain} ${profile.techStackOrFramework.join(' ')} ${profile.requiredContextAnchors.join(' ')} ${sampleText.slice(0, 2500)}`;

  const extraAnchors: string[] = [];
  const extraForbidden: string[] = [];

  for (const rule of ECOSYSTEM_DRIFT_RULES) {
    if (rule.matchers.some((rx) => rx.test(combined))) {
      for (const anchor of rule.canonicalAnchors) {
        if (combined.toLowerCase().includes(anchor.toLowerCase())) {
          extraAnchors.push(anchor);
        }
      }
      extraForbidden.push(...rule.competingStacks);
    }
  }

  const sanitizedInputs = [
    ...profile.requiredContextAnchors.map(sanitizeAnchorPhrase),
    ...extraAnchors.map(sanitizeAnchorPhrase),
  ].filter((a) => a.length >= 2);

  const requiredContextAnchors = dedupeStringsCI(sanitizedInputs, 10);
  const anchorLower = new Set(requiredContextAnchors.map((a) => a.toLowerCase()));
  const stackLower = new Set(profile.techStackOrFramework.map((s) => s.toLowerCase()));

  const forbiddenDriftTerms = dedupeStringsCI(
    [...profile.forbiddenDriftTerms, ...extraForbidden].filter(
      (term) => !anchorLower.has(term.toLowerCase()) && !stackLower.has(term.toLowerCase()),
    ),
    20,
  );

  return {
    ...profile,
    techStackOrFramework: dedupeStringsCI(profile.techStackOrFramework, 12),
    requiredContextAnchors,
    forbiddenDriftTerms,
  };
}

// ============================================================================
// 4. Context-Anchored Query Generation (ar / en / ru) + Deep Retry Queries
// ============================================================================

function extractLatinTechTerms(text: string): string[] {
  const matches =
    text.match(/(?:\.?NET\b|ASP\.NET(?:\s+Core)?|C#|C\+\+|F#|[A-Za-z][A-Za-z0-9.+#/-]{1,28})/g) ??
    [];
  const stopWords = new Set([
    'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'over', 'page', 'section',
    'chapter', 'introduction', 'overview', 'basics', 'summary', 'concept', 'example',
  ]);
  return dedupeStringsCI(
    matches.filter((m) => m.length >= 2 && !stopWords.has(m.toLowerCase())),
    6,
  );
}

function selectPrimaryAnchor(contextProfile: DocumentContextProfile): string {
  const candidates = [
    ...contextProfile.techStackOrFramework,
    ...contextProfile.requiredContextAnchors,
  ]
    .map(sanitizeAnchorPhrase)
    .filter((a) => a.length >= 2);

  // Prefer concise, explicit anchors (<= 28 chars) first so queries remain high-recall on YouTube
  const crisp = candidates.find((c) => c.length <= 28);
  return crisp ?? candidates[0] ?? '';
}

function selectSecondaryAnchor(contextProfile: DocumentContextProfile, primaryAnchor: string): string {
  const primaryLower = primaryAnchor.toLowerCase();
  const candidates = [
    ...contextProfile.requiredContextAnchors,
    ...contextProfile.techStackOrFramework,
  ]
    .map(sanitizeAnchorPhrase)
    .filter((a) => a.length >= 2 && a.toLowerCase() !== primaryLower);
  return candidates[0] ?? '';
}

/**
 * Generates concise, context-anchored short-video search queries strictly in `userTargetLanguage`
 * (`ar`, `en`, or `ru`), injecting `requiredContextAnchors` and preserving canonical technical names.
 */
export function buildContextAnchoredQueries(
  node: Pick<
    SubConceptNode,
    | 'title'
    | 'explanation'
    | 'keyFactsFromPdf'
    | 'technicalTerms'
    | 'searchQueries'
    | 'searchableConceptEn'
    | 'searchableConceptAr'
    | 'searchQueriesByLang'
  >,
  mainConceptTitle: string,
  contextProfile: DocumentContextProfile,
): string[] {
  const targetLang = contextProfile.userTargetLanguage;
  const anchorPrefix = selectPrimaryAnchor(contextProfile);
  const secondaryAnchor = selectSecondaryAnchor(contextProfile, anchorPrefix);

  const preferredTitleRaw =
    targetLang === 'ar'
      ? node.searchableConceptAr || node.title
      : targetLang === 'en'
        ? node.searchableConceptEn || node.title
        : node.title;
  const conceptTitle = sanitizeConceptTitle(preferredTitleRaw, 110);
  const cleanRawTitle = sanitizeConceptTitle(node.title, 110);
  const cleanMainTitle = sanitizeConceptTitle(mainConceptTitle, 80);
  const parentContext = anchorPrefix || cleanMainTitle || sanitizeConceptTitle(contextProfile.primaryDomain, 48);

  const techTerms = dedupeStringsCI(
    [
      ...(node.technicalTerms ?? []).map((t) => sanitizeConceptTitle(t, 60)),
      ...extractLatinTechTerms(
        `${cleanRawTitle} ${node.searchableConceptEn ?? ''} ${node.keyFactsFromPdf.join(' ')}`,
      ),
    ].filter((t) => t.length >= 2),
    4,
  );
  const topTech = techTerms.find(
    (t) => t.toLowerCase() !== anchorPrefix.toLowerCase(),
  );

  const simplified = simplifyAcademicHeadingToQueries(cleanRawTitle || conceptTitle, {
    parentTopic: parentContext,
    contextAnchors: contextProfile.requiredContextAnchors,
    keywordsPrimary: [conceptTitle, cleanMainTitle].filter(Boolean),
    keywordsEnglish: [node.searchableConceptEn ?? '', ...techTerms].filter(Boolean),
  });
  const enriched = enrichAmbiguousConceptTitle(conceptTitle || cleanRawTitle, {
    parentTopic: parentContext,
    contextAnchors: contextProfile.requiredContextAnchors,
    keywordsEnglish: techTerms,
  });

  const ensureAnchored = (rawQuery: string): string => {
    const clean = normalizeTextNFC(rawQuery).replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    if (anchorPrefix && !clean.toLowerCase().includes(anchorPrefix.toLowerCase())) {
      return `${anchorPrefix} ${clean}`.slice(0, 110).trim();
    }
    return clean.slice(0, 110).trim();
  };

  const langSpecificSeeded =
    targetLang === 'en'
      ? node.searchQueriesByLang?.en ?? []
      : targetLang === 'ar'
        ? node.searchQueriesByLang?.ar ?? []
        : [];
  const seeded = [...(node.searchQueries ?? []), ...langSpecificSeeded]
    .map((q) => ensureAnchored(sanitizeConceptTitle(q, 110)))
    .filter((q) => q.length >= 4 && queryMatchesTargetLanguage(q, targetLang));

  const generated: string[] = [];

  if (targetLang === 'ar') {
    const stackTag = anchorPrefix ? `${anchorPrefix} ` : '';
    const techTag =
      topTech && !conceptTitle.toLowerCase().includes(topTech.toLowerCase()) ? ` ${topTech}` : '';
    const mainTag =
      cleanMainTitle &&
      cleanMainTitle.toLowerCase() !== conceptTitle.toLowerCase() &&
      cleanMainTitle.length <= 42
        ? `${cleanMainTitle} `
        : '';
    for (const q of simplified.arHybrid) {
      generated.push(ensureAnchored(q));
    }
    generated.push(
      ensureAnchored(`شرح ${stackTag}${enriched.enrichedSearchTitle}${techTag} بالعربي`),
      ensureAnchored(`${stackTag}${conceptTitle}${techTag} شرح باختصار`),
      ensureAnchored(`شرح ${stackTag}${mainTag}${conceptTitle}`),
    );
  } else if (targetLang === 'ru') {
    const stackTag = anchorPrefix ? `${anchorPrefix} ` : '';
    const techTag =
      topTech && !conceptTitle.toLowerCase().includes(topTech.toLowerCase()) ? ` ${topTech}` : '';
    generated.push(
      ensureAnchored(`${stackTag}${conceptTitle}${techTag} объяснение простыми словами`),
      ensureAnchored(`${stackTag}${conceptTitle}${techTag} урок кратко`),
      ensureAnchored(`${stackTag}${conceptTitle} разбор за 2 минуты`),
    );
  } else {
    const stackTag = anchorPrefix ? `${anchorPrefix} ` : '';
    const extraTag =
      secondaryAnchor && !`${stackTag}${enriched.enrichedSearchTitle}`.toLowerCase().includes(secondaryAnchor.toLowerCase())
        ? ` ${secondaryAnchor}`
        : '';
    for (const q of simplified.enFocused) {
      generated.push(ensureAnchored(q));
    }
    generated.push(
      ensureAnchored(`${stackTag}${enriched.enrichedSearchTitle} explained simply`),
      ensureAnchored(`${stackTag}${enriched.enrichedSearchTitle}${extraTag} quick tutorial`),
      ensureAnchored(`${stackTag}${enriched.enrichedSearchTitle} in 2 minutes`),
    );
  }

  return dedupeStringsCI([...seeded, ...generated].filter((q) => q.length >= 4), 3);
}

/**
 * Generates Stage 2 broadened / deep retry search queries when Stage 1 queries yield zero videos
 * passing the strict quality gate. Queries stay in `userTargetLanguage` while simplifying
 * academic phrasing into core teachable concepts.
 */
export function buildDeepRetryQueries(
  node: Pick<SubConceptNode, 'title' | 'explanation' | 'keyFactsFromPdf' | 'technicalTerms'>,
  mainConceptTitle: string,
  contextProfile: DocumentContextProfile,
): string[] {
  const targetLang = contextProfile.userTargetLanguage;
  const anchorPrefix = selectPrimaryAnchor(contextProfile);
  const conceptTitle = sanitizeConceptTitle(node.title, 110);
  const cleanMainTitle = sanitizeConceptTitle(mainConceptTitle, 80);
  const parentContext = anchorPrefix || cleanMainTitle || sanitizeConceptTitle(contextProfile.primaryDomain, 48);
  const techTerms = dedupeStringsCI(
    [
      ...(node.technicalTerms ?? []).map((t) => sanitizeConceptTitle(t, 60)),
      ...extractLatinTechTerms(`${conceptTitle} ${node.keyFactsFromPdf.join(' ')}`),
    ].filter((t) => t.length >= 2),
    4,
  );
  const topTech = techTerms.find((t) => t.toLowerCase() !== anchorPrefix.toLowerCase());
  const stackTag = anchorPrefix ? `${anchorPrefix} ` : '';
  const simplified = simplifyAcademicHeadingToQueries(conceptTitle, {
    parentTopic: parentContext,
    contextAnchors: contextProfile.requiredContextAnchors,
    keywordsPrimary: [conceptTitle, cleanMainTitle].filter(Boolean),
    keywordsEnglish: techTerms,
  });

  const ensureAnchored = (rawQuery: string): string => {
    const clean = normalizeTextNFC(rawQuery).replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    if (anchorPrefix && !clean.toLowerCase().includes(anchorPrefix.toLowerCase())) {
      return `${anchorPrefix} ${clean}`.slice(0, 110).trim();
    }
    return clean.slice(0, 110).trim();
  };

  const retryQueries: string[] = [];

  if (targetLang === 'ar') {
    for (const broadened of simplified.arBroadened) {
      retryQueries.push(ensureAnchored(broadened));
    }
    if (topTech) {
      retryQueries.push(ensureAnchored(`شرح ${stackTag}${topTech} بالعربي`));
    }
    if (cleanMainTitle && cleanMainTitle.toLowerCase() !== conceptTitle.toLowerCase()) {
      retryQueries.push(ensureAnchored(`شرح ${stackTag}${cleanMainTitle} ${conceptTitle}`));
    }
    retryQueries.push(ensureAnchored(`ما هو ${stackTag}${conceptTitle} شرح`));
  } else if (targetLang === 'ru') {
    if (topTech) {
      retryQueries.push(ensureAnchored(`${stackTag}${topTech} объяснение на русском`));
    }
    if (cleanMainTitle && cleanMainTitle.toLowerCase() !== conceptTitle.toLowerCase()) {
      retryQueries.push(ensureAnchored(`${stackTag}${cleanMainTitle} ${conceptTitle} урок`));
    }
    retryQueries.push(ensureAnchored(`что такое ${stackTag}${conceptTitle}`));
  } else {
    const latinConcept =
      analyzeScriptRatios(conceptTitle).arabicCount === 0 &&
      analyzeScriptRatios(conceptTitle).cyrillicCount === 0
        ? conceptTitle
        : '';
    const latinMain =
      analyzeScriptRatios(cleanMainTitle).arabicCount === 0 &&
      analyzeScriptRatios(cleanMainTitle).cyrillicCount === 0
        ? cleanMainTitle
        : '';
    const secondTech = techTerms.find(
      (t) =>
        t.toLowerCase() !== anchorPrefix.toLowerCase() &&
        t.toLowerCase() !== (topTech ?? '').toLowerCase(),
    );

    for (const broadened of simplified.enBroadened) {
      retryQueries.push(ensureAnchored(`${broadened} explained`));
    }
    if (topTech) {
      retryQueries.push(ensureAnchored(`${stackTag}${topTech} tutorial`));
    }
    if (topTech && secondTech) {
      retryQueries.push(ensureAnchored(`${stackTag}${topTech} ${secondTech} explained`));
    }
    if (latinMain && latinConcept && latinMain.toLowerCase() !== latinConcept.toLowerCase()) {
      retryQueries.push(ensureAnchored(`${stackTag}${latinMain} ${latinConcept} explained`));
    } else if (latinMain && topTech && latinMain.toLowerCase() !== topTech.toLowerCase()) {
      retryQueries.push(ensureAnchored(`${stackTag}${latinMain} ${topTech} explained`));
    }
    if (latinConcept) {
      retryQueries.push(ensureAnchored(`what is ${stackTag}${latinConcept}`));
    } else if (topTech) {
      retryQueries.push(ensureAnchored(`what is ${stackTag}${topTech}`));
    }
  }

  return dedupeStringsCI(
    retryQueries.filter((q) => q.length >= 4 && queryMatchesTargetLanguage(q, targetLang)),
    3,
  );
}

/**
 * Generates Stage 3 cross-language English YouTube queries when preferred non-English
 * Stages 1 & 2 return zero valid educational videos.
 */
export function buildEnglishFallbackQueries(
  node: Pick<
    SubConceptNode,
    'title' | 'explanation' | 'keyFactsFromPdf' | 'technicalTerms' | 'searchableConceptEn' | 'searchQueriesByLang'
  >,
  mainConceptTitle: string,
  contextProfile: DocumentContextProfile,
): string[] {
  const cleanTitle = sanitizeConceptTitle(node.searchableConceptEn || node.title, 110);
  const cleanMain = sanitizeConceptTitle(mainConceptTitle, 80);
  const latinAnchor = [
    ...contextProfile.techStackOrFramework,
    ...contextProfile.requiredContextAnchors,
    contextProfile.primaryDomain,
  ]
    .map((a) => sanitizeAnchorPhrase(sanitizeConceptTitle(a, 48)))
    .find((a) => a.length >= 2 && analyzeScriptRatios(a).latinRatio >= 0.55) ?? '';

  const techTerms = dedupeStringsCI(
    [
      ...(node.technicalTerms ?? []).map((t) => sanitizeConceptTitle(t, 60)),
      ...extractLatinTechTerms(`${node.title} ${node.searchableConceptEn ?? ''} ${node.keyFactsFromPdf.join(' ')}`),
    ].filter((t) => t.length >= 2 && analyzeScriptRatios(t).latinRatio >= 0.5),
    4,
  );

  const simplified = simplifyAcademicHeadingToQueries(cleanTitle, {
    parentTopic: latinAnchor || cleanMain,
    contextAnchors: contextProfile.requiredContextAnchors,
    keywordsEnglish: techTerms,
  });
  const enriched = enrichAmbiguousConceptTitle(cleanTitle, {
    parentTopic: latinAnchor || cleanMain,
    contextAnchors: contextProfile.requiredContextAnchors,
    keywordsEnglish: techTerms,
  });

  const seededEn = (node.searchQueriesByLang?.en ?? [])
    .map((q) => sanitizeConceptTitle(q, 100))
    .filter((q) => q.length >= 4 && queryMatchesTargetLanguage(q, 'en'));

  const generated: string[] = [
    ...seededEn,
    ...simplified.enFocused,
    `${enriched.enrichedSearchTitle} explained`,
    ...simplified.enBroadened.map((q) => `${q} explained`),
  ];

  if (techTerms[0]) {
    const withAnchor =
      latinAnchor && !techTerms[0].toLowerCase().includes(latinAnchor.toLowerCase())
        ? `${techTerms[0]} ${latinAnchor} explained`
        : `${techTerms[0]} explained`;
    generated.push(withAnchor, `What is ${techTerms[0]}`);
  }

  return dedupeStringsCI(
    generated.filter((q) => q.length >= 4 && queryMatchesTargetLanguage(q, 'en')),
    3,
  );
}

function queryMatchesTargetLanguage(query: string, lang: SupportedTargetLanguage): boolean {
  const r = analyzeScriptRatios(query);
  if (r.totalLetters === 0) return false;
  if (lang === 'ar') return r.arabicCount >= 2;
  if (lang === 'ru') return r.cyrillicCount >= 2;
  return r.latinRatio >= 0.65 && r.arabicCount === 0 && r.cyrillicCount === 0;
}

// ============================================================================
// 5. Strict Quality Gate (MIN_MATCH_SCORE = 80 + 3 Hard Rejection Rules)
// ============================================================================

const ARABIC_INSTRUCTION_MARKERS =
  /[\u0600-\u06FF]{2,}/;
const RUSSIAN_INSTRUCTION_MARKERS =
  /[\u0400-\u04FF]{2,}/;

/**
 * Normalizes Arabic orthography (alef forms, taa marbuta, alef maqsura, diacritics, tatweel)
 * so educational titles like "التأطير" / "تاطير" or "طبقة" / "طبقه" match accurately without
 * relaxing language or context-drift rules.
 */
export function normalizeArabicOrthography(text: string): string {
  return normalizeTextNFC(text)
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '') // strip tashkeel & tatweel
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي');
}

function stemArabicToken(token: string): string {
  if (!/[\u0600-\u06FF]/.test(token) || token.length < 4) return token;
  let stemmed = token;
  // Strip common Arabic prefixes (وال / بال / كال / فال / لل / ال) while preserving a >= 3 char root
  const prefixes = ['وال', 'بال', 'كال', 'فال', 'لل', 'ال'];
  for (const prefix of prefixes) {
    if (stemmed.startsWith(prefix) && stemmed.length - prefix.length >= 3) {
      stemmed = stemmed.slice(prefix.length);
      break;
    }
  }
  // Strip single-letter conjunction/preposition prefix (و / ب / ل / ف / ك) when word is long
  if (stemmed.length >= 5 && /^[وبلفك]/.test(stemmed)) {
    const candidate = stemmed.slice(1);
    if (candidate.length >= 4) {
      stemmed = candidate;
    }
  }
  return stemmed;
}

function tokenizeForFactCheck(text: string): string[] {
  const rawTokens = normalizeArabicOrthography(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}.+#\s]/gu, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);

  const out: string[] = [];
  for (const tok of rawTokens) {
    out.push(tok);
    if (/[\u0600-\u06FF]/.test(tok)) {
      const stemmed = stemArabicToken(tok);
      if (stemmed !== tok && stemmed.length >= 3) {
        out.push(stemmed);
      }
    }
  }
  return out;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsWholeTerm(haystackLower: string, term: string): boolean {
  const clean = normalizeArabicOrthography(term).trim().toLowerCase();
  if (!clean) return false;
  const normalizedHaystack = normalizeArabicOrthography(haystackLower).toLowerCase();
  // For symbol-bearing tech terms like C#, .NET, ASP.NET Core, use bounded substring check
  if (/[^a-z0-9\s\u0600-\u06FF\u0400-\u04FF]/i.test(clean)) {
    const escaped = escapeRegExp(clean);
    return new RegExp(`(?:^|[\\s(\\[,/|:-])${escaped}(?:$|[\\s)\\],/|:.!?])`, 'i').test(normalizedHaystack);
  }
  if (/[\u0600-\u06FF]/.test(clean)) {
    // Allow optional Arabic definite/conjunction prefix on Arabic terms (e.g. "الشبكات" matching "شبكات")
    const stemmedTerm = clean
      .split(/\s+/)
      .map((w) => stemArabicToken(w))
      .join('\\s+(?:ال)?');
    const escapedExact = escapeRegExp(clean);
    if (
      new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:وال|بال|كال|فال|لل|ال)?${escapedExact}(?:$|[^\\p{L}\\p{N}])`, 'iu').test(
        normalizedHaystack,
      )
    ) {
      return true;
    }
    return new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:وال|بال|كال|فال|لل|ال)?${stemmedTerm}(?:$|[^\\p{L}\\p{N}])`, 'iu').test(
      normalizedHaystack,
    );
  }
  const escaped = escapeRegExp(clean);
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?:$|[^\\p{L}\\p{N}])`, 'iu').test(normalizedHaystack);
}

/**
 * Checks whether a candidate video satisfies `userTargetLanguage` while permitting
 * bilingual technical titles (e.g. "شرح ASP.NET Core MVC Routing" for `ar` or
 * "Объяснение ASP.NET Core MVC Routing" for `ru`).
 */
export function passesStrictTargetLanguageRule(
  video: Pick<CanonicalVideo, 'title' | 'description' | 'language' | 'defaultAudioLanguage'>,
  targetLang: SupportedTargetLanguage,
): { passed: boolean; reason?: string } {
  const title = normalizeTextNFC(video.title);
  const desc = normalizeTextNFC(video.description ?? '').slice(0, 400);
  const combined = `${title} ${desc}`;
  const titleRatios = analyzeScriptRatios(title);
  const combinedRatios = analyzeScriptRatios(combined);
  const audioLang = (video.defaultAudioLanguage ?? '').trim().toLowerCase();

  if (targetLang === 'ar') {
    if (audioLang && !audioLang.startsWith('ar') && titleRatios.arabicCount < 4) {
      return { passed: false, reason: `Audio language (${audioLang}) does not match Arabic.` };
    }
    // Bilingual tech titles are allowed as long as Arabic instructional text is present
    const hasArabicTitle = ARABIC_INSTRUCTION_MARKERS.test(title) && titleRatios.arabicCount >= 4;
    const hasArabicAudio = audioLang.startsWith('ar');
    if (hasArabicTitle || (hasArabicAudio && combinedRatios.arabicCount >= 4)) {
      return { passed: true };
    }
    return { passed: false, reason: 'Video metadata is not in Arabic (userTargetLanguage=ar).' };
  }

  if (targetLang === 'ru') {
    if (audioLang && !audioLang.startsWith('ru') && titleRatios.cyrillicCount < 4) {
      return { passed: false, reason: `Audio language (${audioLang}) does not match Russian.` };
    }
    const hasRussianTitle = RUSSIAN_INSTRUCTION_MARKERS.test(title) && titleRatios.cyrillicCount >= 4;
    const hasRussianAudio = audioLang.startsWith('ru');
    if (hasRussianTitle || (hasRussianAudio && combinedRatios.cyrillicCount >= 4)) {
      return { passed: true };
    }
    return { passed: false, reason: 'Video metadata is not in Russian (userTargetLanguage=ru).' };
  }

  // targetLang === 'en'
  if (audioLang && !audioLang.startsWith('en')) {
    return { passed: false, reason: `Audio language (${audioLang}) does not match English.` };
  }
  if (titleRatios.arabicRatio >= 0.2 || titleRatios.cyrillicRatio >= 0.2) {
    return { passed: false, reason: 'Video title is non-English (userTargetLanguage=en).' };
  }
  if (combinedRatios.latinRatio < 0.65) {
    return { passed: false, reason: 'Video text lacks sufficient English signal.' };
  }
  return { passed: true };
}

/**
 * Evaluates a candidate video against the **3 Hard Rejection Rules** (automatic score = 0)
 * and the strict `MIN_MATCH_SCORE = 80` gate:
 * 1. CONTEXT_DRIFT: conflicts with `forbiddenDriftTerms` or misses required ecosystem anchors.
 * 2. WRONG_LANGUAGE: violates `userTargetLanguage` (with bilingual tech-title allowance).
 * 3. SUPERFICIAL_MISMATCH: fails to connect with the specific sub-concept & `keyFactsFromPdf`.
 * 4. BELOW_THRESHOLD: combined score < 80.
 */
export function evaluateStrictQualityGate(input: {
  candidate: Pick<
    CanonicalVideo,
    'externalVideoId' | 'title' | 'description' | 'channelTitle' | 'durationSeconds' | 'language' | 'defaultAudioLanguage'
  > &
    Partial<Pick<CanonicalVideo, 'provider' | 'embedUrl' | 'directVideoUrl' | 'viewCount' | 'externalUrl' | 'isVertical'>>;
  subConcept: SubConceptNode;
  mainConceptTitle: string;
  contextProfile: DocumentContextProfile;
  aiScore?: number;
  aiReason?: string;
  minMatchScore?: number;
  /** Enables Stage 3 English YouTube cross-language fallback for non-English sessions. */
  allowEnglishFallback?: boolean;
}): StrictQualityEvaluation {
  const { candidate, subConcept, mainConceptTitle, contextProfile } = input;
  const isFallback = isFallbackVideoProvider(candidate.provider);
  const minScore =
    input.minMatchScore ?? (isFallback ? FALLBACK_MIN_MATCH_SCORE : STRICT_MIN_MATCH_SCORE);
  const videoText = normalizeTextNFC(`${candidate.title} ${candidate.description ?? ''}`);
  const videoTextLower = videoText.toLowerCase();
  const titleLower = normalizeTextNFC(candidate.title).toLowerCase();

  // Hard Rejection Rule #0: Block off-topic, clickbait, kids entertainment, sports/football, military promos & unrelated conference plenaries
  const conceptContextForBlocklist = `${subConcept.title} ${subConcept.searchableConceptEn ?? ''} ${mainConceptTitle} ${contextProfile.primaryDomain}`;
  const offTopicCheck = evaluateOffTopicContent(candidate, conceptContextForBlocklist);
  if (offTopicCheck.blocked) {
    return {
      videoId: candidate.externalVideoId,
      passed: false,
      score: 0,
      rejectionReason: 'CONTEXT_DRIFT',
      reasonShort: `Blocked off-topic or non-educational content (${offTopicCheck.category}).`,
      matchedFactCount: 0,
      anchorHits: [],
      driftHits: [offTopicCheck.category ?? 'OFF_TOPIC'],
    };
  }

  // Hard Rejection Rule #1a: Explicit CONTEXT_DRIFT (competing framework/ecosystem term detected)
  // Kept 100% strict across ALL providers (YouTube + fallback providers).
  const GENERIC_SHARED_PATTERNS = new Set([
    'mvc',
    'mvvm',
    'mvp',
    'rest',
    'rest api',
    'api',
    'http',
    'crud',
    'orm',
    'oop',
    'di',
    'json',
    'html',
    'css',
  ]);
  const specificStacks = contextProfile.techStackOrFramework.filter(
    (s) => !GENERIC_SHARED_PATTERNS.has(s.trim().toLowerCase()),
  );
  const driftGuardStacks =
    specificStacks.length > 0 ? specificStacks : contextProfile.techStackOrFramework;

  const driftHits = contextProfile.forbiddenDriftTerms.filter((term) =>
    containsWholeTerm(videoTextLower, term),
  );
  const anchorHits = contextProfile.requiredContextAnchors.filter((anchor) =>
    containsWholeTerm(videoTextLower, anchor),
  );
  const stackHits = contextProfile.techStackOrFramework.filter((stack) =>
    containsWholeTerm(videoTextLower, stack),
  );
  const exclusiveStackHits = driftGuardStacks.filter((stack) =>
    containsWholeTerm(videoTextLower, stack),
  );
  const exclusiveTitleStackHits = driftGuardStacks.filter((stack) =>
    containsWholeTerm(titleLower, stack),
  );
  const titleDriftHits = contextProfile.forbiddenDriftTerms.filter((term) =>
    containsWholeTerm(titleLower, term),
  );

  // If a competing framework (e.g., Laravel/PHP/Django) appears and the actual target tech stack does not,
  // hard-reject as CONTEXT_DRIFT (score = 0) even if generic terms like "MVC" or "Routing" overlap.
  if (driftHits.length > 0 && exclusiveStackHits.length === 0) {
    return {
      videoId: candidate.externalVideoId,
      passed: false,
      score: 0,
      rejectionReason: 'CONTEXT_DRIFT',
      reasonShort: `Context drift: video covers ${driftHits[0]} instead of ${driftGuardStacks[0] ?? contextProfile.primaryDomain}.`,
      matchedFactCount: 0,
      anchorHits,
      driftHits,
    };
  }

  // If a competing framework appears directly in the video TITLE without the target tech stack in the title, reject immediately
  if (titleDriftHits.length > 0 && exclusiveTitleStackHits.length === 0) {
    return {
      videoId: candidate.externalVideoId,
      passed: false,
      score: 0,
      rejectionReason: 'CONTEXT_DRIFT',
      reasonShort: `Context drift in title: focuses on ${titleDriftHits[0]} rather than ${contextProfile.techStackOrFramework[0] ?? contextProfile.primaryDomain}.`,
      matchedFactCount: 0,
      anchorHits,
      driftHits: titleDriftHits,
    };
  }

  // Hard Rejection Rule #2: WRONG_LANGUAGE
  // Stages 1 & 2 stay strictly on userTargetLanguage; Stage 3 (allowEnglishFallback) and
  // Stage 4 fallback providers permit strong English educational videos as a labeled fallback.
  const langCheck = passesStrictTargetLanguageRule(candidate, contextProfile.userTargetLanguage);
  let isFallbackLanguage = false;
  if (!langCheck.passed) {
    if ((isFallback || input.allowEnglishFallback) && contextProfile.userTargetLanguage !== 'en') {
      const englishCheck = passesStrictTargetLanguageRule(candidate, 'en');
      if (englishCheck.passed) {
        isFallbackLanguage = true;
      } else {
        return {
          videoId: candidate.externalVideoId,
          passed: false,
          score: 0,
          rejectionReason: 'WRONG_LANGUAGE',
          reasonShort: langCheck.reason ?? `Video language does not match ${contextProfile.userTargetLanguage}.`,
          matchedFactCount: 0,
          anchorHits,
          driftHits,
        };
      }
    } else {
      return {
        videoId: candidate.externalVideoId,
        passed: false,
        score: 0,
        rejectionReason: 'WRONG_LANGUAGE',
        reasonShort: langCheck.reason ?? `Video language does not match ${contextProfile.userTargetLanguage}.`,
        matchedFactCount: 0,
        anchorHits,
        driftHits,
      };
    }
  }

  // Hard Rejection Rule #3: SUPERFICIAL_MISMATCH
  const videoTokens = new Set(tokenizeForFactCheck(videoText));
  const titleTokens = new Set(tokenizeForFactCheck(candidate.title));

  const subConceptTokens = Array.from(
    new Set(
      tokenizeForFactCheck(
        `${subConcept.title} ${(subConcept.technicalTerms ?? []).join(' ')}`,
      ).filter((t) => t.length >= 3),
    ),
  );
  const conceptTitleHits = subConceptTokens.filter((t) => titleTokens.has(t)).length;
  const conceptBodyHits = subConceptTokens.filter((t) => videoTokens.has(t)).length;
  const conceptCoverage =
    subConceptTokens.length > 0
      ? Math.min(1, conceptBodyHits / Math.min(subConceptTokens.length, 6))
      : 0;

  let matchedFactCount = 0;
  for (const fact of subConcept.keyFactsFromPdf) {
    const factTokens = Array.from(
      new Set(tokenizeForFactCheck(fact).filter((t) => t.length >= 3)),
    );
    if (factTokens.length === 0) continue;
    const hits = factTokens.filter((t) => videoTokens.has(t)).length;
    if (hits >= Math.min(2, factTokens.length) || hits / factTokens.length >= 0.35) {
      matchedFactCount += 1;
    }
  }

  // Also check main concept overlap for context cohesion
  const mainTokens = Array.from(
    new Set(tokenizeForFactCheck(mainConceptTitle).filter((t) => t.length >= 3)),
  );
  const mainHits = mainTokens.filter((t) => videoTokens.has(t)).length;

  // Reject generic-only word matches (e.g. matching only "AI" or "Learning" without the specific concept)
  const specificConceptCheck = hasSpecificConceptMatch(videoText, [
    subConcept.title,
    subConcept.searchableConceptEn ?? '',
    subConcept.searchableConceptAr ?? '',
    ...(subConcept.technicalTerms ?? []),
  ]);
  if (specificConceptCheck.hasSpecificTokens && !specificConceptCheck.matchedSpecific) {
    return {
      videoId: candidate.externalVideoId,
      passed: false,
      score: 0,
      rejectionReason: 'SUPERFICIAL_MISMATCH',
      reasonShort: `Generic match only: video does not specifically cover "${subConcept.title}".`,
      matchedFactCount,
      anchorHits,
      driftHits,
    };
  }

  // Reject superficial matches that fail to address the specific sub-concept or its facts
  const hasSpecificSubConceptSignal =
    conceptTitleHits >= 1 ||
    conceptCoverage >= 0.35 ||
    matchedFactCount >= 1 ||
    (specificConceptCheck.hasSpecificTokens && specificConceptCheck.matchedSpecific) ||
    (isFallback && conceptBodyHits >= 1 && (anchorHits.length >= 1 || mainHits >= 1)) ||
    (typeof input.aiScore === 'number' && input.aiScore >= 85 && conceptBodyHits >= 1);

  if (!hasSpecificSubConceptSignal) {
    return {
      videoId: candidate.externalVideoId,
      passed: false,
      score: 0,
      rejectionReason: 'SUPERFICIAL_MISMATCH',
      reasonShort: `Superficial mismatch: video does not explain "${subConcept.title}" or its PDF facts.`,
      matchedFactCount,
      anchorHits,
      driftHits,
    };
  }

  // Hard Rejection Rule #1b: Missing required ecosystem/framework lock when PDF is tech-stack locked
  const hasStrictTechLock =
    contextProfile.techStackOrFramework.length > 0 &&
    contextProfile.requiredContextAnchors.length > 0;
  if (hasStrictTechLock && anchorHits.length === 0 && stackHits.length === 0) {
    return {
      videoId: candidate.externalVideoId,
      passed: false,
      score: 0,
      rejectionReason: 'CONTEXT_DRIFT',
      reasonShort: `Missing required domain anchor (${contextProfile.requiredContextAnchors.slice(0, 2).join(' / ')}).`,
      matchedFactCount,
      anchorHits: [],
      driftHits,
    };
  }

  // Compute deterministic alignment score (0..100)
  // Fallback providers use fair 70/20/10 weighting (no YouTube whitelist penalty).
  let deterministicScore: number;
  if (isFallback) {
    // 1) Topic, concept & context-lock relevance: up to 70 pts
    const anchorPoints =
      contextProfile.requiredContextAnchors.length > 0
        ? anchorHits.length > 0 || stackHits.length > 0
          ? Math.min(22, 18 + Math.max(0, anchorHits.length + stackHits.length - 1) * 2)
          : 4
        : 18;
    const conceptPoints = Math.min(
      34,
      Math.round(conceptCoverage * 24 + Math.min(2, conceptTitleHits) * 10 + (conceptBodyHits >= 2 ? 4 : 0)),
    );
    const factCohesionPoints = Math.min(
      14,
      matchedFactCount > 0 ? 10 + Math.min(2, matchedFactCount - 1) * 2 : mainHits > 0 ? 9 : 5,
    );
    const topicRelevance = Math.min(70, anchorPoints + conceptPoints + factCohesionPoints);

    // 2) Duration fit: up to 20 pts (15s-240s = 20 pts; 241s-600s = 14 pts)
    const dur = candidate.durationSeconds;
    const fallbackDurationScore =
      dur >= 15 && dur <= 240
        ? 20
        : dur > 240 && dur <= 600
          ? 14
          : dur >= 10 && dur < 15
            ? 10
            : 0;

    // 3) Metadata, engagement & playability: up to 10 pts
    const hasPlayableUrl =
      Boolean(candidate.embedUrl && candidate.embedUrl.startsWith('https://')) ||
      Boolean(candidate.directVideoUrl && candidate.directVideoUrl.startsWith('https://')) ||
      candidate.externalVideoId.length >= 2;
    const hasRichMeta =
      normalizeTextNFC(candidate.title).trim().length >= 8 &&
      (normalizeTextNFC(candidate.description ?? '').trim().length >= 12 ||
        normalizeTextNFC(candidate.channelTitle ?? '').trim().length >= 2);
    const hasQualitySignal =
      (candidate.viewCount ?? 0) >= 100 ||
      /tutorial|explained|lecture|course|lesson|science|math|university|academy|شرح|درس|مفهوم|урок|объяснение/i.test(
        `${candidate.title} ${candidate.channelTitle}`,
      );
    const playabilityScore = Math.min(
      10,
      (hasPlayableUrl ? 4 : 0) + (hasRichMeta ? 4 : 2) + (hasQualitySignal ? 2 : 0),
    );

    deterministicScore = Math.min(100, topicRelevance + fallbackDurationScore + playabilityScore);
  } else {
    const anchorScore =
      contextProfile.requiredContextAnchors.length > 0
        ? Math.min(25, anchorHits.length * 15)
        : 20;
    const conceptScore = Math.min(
      40,
      Math.round(conceptCoverage * 28 + Math.min(2, conceptTitleHits) * 8),
    );
    const factScore = Math.min(
      20,
      matchedFactCount > 0 ? 12 + Math.min(2, matchedFactCount - 1) * 4 : mainHits > 0 ? 8 : 0,
    );
    const durationScore =
      candidate.durationSeconds >= 30 && candidate.durationSeconds <= 180
        ? 15
        : candidate.durationSeconds > 180 && candidate.durationSeconds <= 300
          ? 10
          : 4;

    deterministicScore = Math.min(100, anchorScore + conceptScore + factScore + durationScore);
  }

  let finalScore =
    typeof input.aiScore === 'number' && Number.isFinite(input.aiScore)
      ? Math.round(
          Math.max(
            0,
            Math.min(
              100,
              isFallback
                ? Math.max(deterministicScore, input.aiScore * 0.45 + deterministicScore * 0.55)
                : input.aiScore * 0.65 + deterministicScore * 0.35,
            ),
          ),
        )
      : deterministicScore;

  // Require BOTH specific topical alignment AND educational intent before awarding > 70%
  const educationalIntentMet = hasEducationalIntent({
    title: candidate.title,
    description: candidate.description ?? '',
    channelTitle: candidate.channelTitle ?? '',
    provider: candidate.provider ?? 'YOUTUBE',
  });
  const passesTopicalAndEducational =
    specificConceptCheck.matchedSpecific && educationalIntentMet;

  if (!passesTopicalAndEducational) {
    finalScore = Math.min(finalScore, 68);
  } else if (
    resolveVideoIsVertical({
      isVertical: candidate.isVertical,
      externalUrl: candidate.externalUrl,
      title: candidate.title,
      description: candidate.description,
    })
  ) {
    // Preserve DOCUMENT_MODE +12 vertical Shorts priority boost (while allowing horizontal educational videos)
    finalScore = Math.min(100, finalScore + VERTICAL_SHORTS_PRIORITY_BONUS);
  }

  const fallbackPrefix = isFallbackLanguage
    ? contextProfile.userTargetLanguage === 'ar'
      ? 'بديل تعليمي بالإنجليزية • '
      : 'English fallback • '
    : '';

  if (finalScore < minScore) {
    return {
      videoId: candidate.externalVideoId,
      passed: false,
      score: finalScore,
      rejectionReason: 'BELOW_THRESHOLD',
      reasonShort:
        input.aiReason ||
        (!educationalIntentMet
          ? `Video lacks clear educational intent for "${subConcept.title}" (capped at ${finalScore}%).`
          : `Score ${finalScore}% is below the strict ${minScore}% quality threshold.`),
      matchedFactCount,
      anchorHits,
      driftHits,
      isFallbackLanguage,
    };
  }

  return {
    videoId: candidate.externalVideoId,
    passed: true,
    score: finalScore,
    reasonShort: `${fallbackPrefix}${
      input.aiReason ||
      `Verified match (${finalScore}%) for ${subConcept.title} in ${contextProfile.primaryDomain}.`
    }`,
    matchedFactCount,
    anchorHits,
    driftHits,
    isFallbackLanguage,
  };
}

// ============================================================================
// 6. Scroll-Stable Live Reels Appender (CRITICAL SCROLL-STABILITY RULE)
// ============================================================================

/**
 * Appends newly discovered Reels strictly AFTER `currentIndex`.
 * - Items at indices `0 .. currentIndex` are NEVER modified, removed, prepended, or reordered.
 * - Deduplicates globally by `youtubeVideoId`.
 * - Keeps all unseen items (indices `> currentIndex`) cleanly ordered by `(pageNumber ASC, orderInPage ASC)`.
 */
function getReelCompositeDedupKey(item: ProgressiveReelItem): string {
  const provider = item.video?.provider ?? 'YOUTUBE';
  const extId = item.video?.externalVideoId || item.youtubeVideoId;
  return extId ? `${provider}:${extId}` : '';
}

export function appendReelsAfterActiveIndex(
  currentItems: ProgressiveReelItem[],
  incomingItems: ProgressiveReelItem[],
  currentIndex: number,
): {
  nextItems: ProgressiveReelItem[];
  addedItems: ProgressiveReelItem[];
  addedCount: number;
} {
  if (incomingItems.length === 0) {
    return { nextItems: currentItems, addedItems: [], addedCount: 0 };
  }

  // When feed is empty, all unique incoming items become the initial feed ordered by page -> orderInPage
  if (currentItems.length === 0) {
    const seen = new Set<string>();
    const uniqueIncoming: ProgressiveReelItem[] = [];
    for (const item of incomingItems) {
      const key = getReelCompositeDedupKey(item);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      uniqueIncoming.push(item);
    }
    uniqueIncoming.sort((a, b) =>
      a.pageNumber !== b.pageNumber
        ? a.pageNumber - b.pageNumber
        : a.orderInPage !== b.orderInPage
          ? a.orderInPage - b.orderInPage
          : b.matchScore - a.matchScore,
    );
    return {
      nextItems: uniqueIncoming,
      addedItems: uniqueIncoming,
      addedCount: uniqueIncoming.length,
    };
  }

  const clampedActive = Math.max(0, Math.min(currentIndex, currentItems.length - 1));
  const frozenPrefix = currentItems.slice(0, clampedActive + 1);
  const unseenTail = currentItems.slice(clampedActive + 1);

  const existingVideoKeys = new Set<string>(
    currentItems.map((item) => getReelCompositeDedupKey(item)).filter(Boolean),
  );
  const addedItems: ProgressiveReelItem[] = [];

  for (const item of incomingItems) {
    const key = getReelCompositeDedupKey(item);
    if (!key || existingVideoKeys.has(key)) continue;
    existingVideoKeys.add(key);
    addedItems.push(item);
  }

  if (addedItems.length === 0) {
    return { nextItems: currentItems, addedItems: [], addedCount: 0 };
  }

  const mergedUnseen = [...unseenTail, ...addedItems].sort((a, b) =>
    a.pageNumber !== b.pageNumber
      ? a.pageNumber - b.pageNumber
      : a.orderInPage !== b.orderInPage
        ? a.orderInPage - b.orderInPage
        : b.matchScore - a.matchScore,
  );

  return {
    nextItems: [...frozenPrefix, ...mergedUnseen],
    addedItems,
    addedCount: addedItems.length,
  };
}

// ============================================================================
// 7. Localized Reels Progress & Curriculum Tag Formatters (ar / en / ru)
// ============================================================================

export function formatProgressiveStatusPill(params: {
  status: ProgressiveFeedStatus;
  language: SupportedTargetLanguage;
  processedPages: number;
  totalPages: number;
  newlyAppendedCount: number;
  discoveredVideosCount: number;
}): string {
  const { status, language, processedPages, totalPages, newlyAppendedCount, discoveredVideosCount } = params;
  const safeTotal = Math.max(1, totalPages);
  const activePage = Math.min(safeTotal, Math.max(1, processedPages + (status === 'streaming' ? 1 : 0)));

  if (status === 'extracting_context') {
    if (language === 'ar') return 'جاري قفل سياق المستند وبناء خريطة الدروس...';
    if (language === 'ru') return 'Анализ контекста документа и стека технологий...';
    return 'Locking document context & curriculum map...';
  }

  if (status === 'completed') {
    if (language === 'ar') {
      return `اكتمل المسح (${safeTotal} صفحات • ${discoveredVideosCount} فيديو مطابق)`;
    }
    if (language === 'ru') {
      return `Готово (${safeTotal} стр. • ${discoveredVideosCount} видео)`;
    }
    return `Discovery complete (${safeTotal} pages • ${discoveredVideosCount} verified videos)`;
  }

  if (status === 'cancelled') {
    if (language === 'ar') return 'تم إيقاف الاكتشاف في الخلفية';
    if (language === 'ru') return 'Фоновый поиск остановлен';
    return 'Background discovery paused';
  }

  // streaming
  if (language === 'ar') {
    const plus = newlyAppendedCount > 0 ? ` • +${newlyAppendedCount} فيديوهات جديدة` : '';
    return `جاري اكتشاف دروس الصفحة ${activePage} من ${safeTotal}${plus}`;
  }
  if (language === 'ru') {
    const plus = newlyAppendedCount > 0 ? ` • +${newlyAppendedCount} новых видео` : '';
    return `Поиск уроков: стр. ${activePage} из ${safeTotal}${plus}`;
  }
  const plus = newlyAppendedCount > 0 ? ` • +${newlyAppendedCount} new videos` : '';
  return `Discovering Page ${activePage} of ${safeTotal}${plus}`;
}

export function formatCurriculumTag(params: {
  pageNumber: number;
  mainConceptTitle: string;
  subConceptTitle: string;
  language: SupportedTargetLanguage;
}): string {
  const pagePrefix =
    params.language === 'ar'
      ? `صفحة ${params.pageNumber}`
      : params.language === 'ru'
        ? `Стр. ${params.pageNumber}`
        : `Page ${params.pageNumber}`;
  const main = params.mainConceptTitle.trim();
  const sub = params.subConceptTitle.trim();
  if (!main || main.toLowerCase() === sub.toLowerCase()) {
    return `${pagePrefix} • ${sub}`;
  }
  return `${pagePrefix} • ${main} • ${sub}`;
}

export type InitialClipsWaitOutcome = 'pending' | 'ready' | 'empty' | 'error' | 'cancelled';

/**
 * Evaluates whether progressive discovery has found enough initial clips (default >= 1)
 * to transition the learner into the Reels tab, or reached a terminal state.
 */
export function evaluateInitialClipsWaitOutcome(
  state: ProgressiveFeedState,
  targetSessionId: string,
  minClips: number = 1,
): InitialClipsWaitOutcome {
  if (!targetSessionId || state.sessionId !== targetSessionId) {
    return 'cancelled';
  }
  const threshold = Math.max(1, Math.floor(minClips));
  if (state.feedItems.length >= threshold) {
    return 'ready';
  }
  if (state.status === 'error') {
    return 'error';
  }
  if (state.status === 'cancelled') {
    return 'cancelled';
  }
  if (state.status === 'completed') {
    return 'empty';
  }
  return 'pending';
}

