import { z } from 'zod';
import {
  type CanonicalVideo,
  detectTextLanguage,
  normalizeTextNFC,
  type SourceAnalysis,
} from './contracts.ts';
import { resolveVideoIsVertical } from './video-orientation.ts';

// ============================================================================
// Page-by-Page Sequential Curation Domain Models, Hard Gates & 100-Point Rubric
// ============================================================================

export type TargetLanguage = 'ar' | 'en' | 'ru';

export const DEFAULT_MAX_DURATION_SECONDS = 180; // Strict 3-minute default cap
export const EXPANDED_MAX_DURATION_SECONDS = 300; // 5-minute single-card fallback expansion
export const DEFAULT_MIN_ACCURACY_THRESHOLD = 80; // Minimum 80% relevance score
/** Priority bonus for vertical Shorts in Document Mode (capped at 100); horizontal videos remain allowed. */
export const VERTICAL_SHORTS_PRIORITY_BONUS = 12;

export const SequentialCurationConfigSchema = z.object({
  targetLanguages: z
    .array(z.enum(['ar', 'en', 'ru']))
    .min(1)
    .max(3)
    .transform((langs) => Array.from(new Set(langs))),
  maxDurationSeconds: z.number().int().min(30).max(300).default(DEFAULT_MAX_DURATION_SECONDS),
  minAccuracyThreshold: z.number().int().min(50).max(100).default(DEFAULT_MIN_ACCURACY_THRESHOLD),
});

export type SequentialCurationConfig = z.infer<typeof SequentialCurationConfigSchema>;

export const DEFAULT_SEQUENTIAL_CONFIG: SequentialCurationConfig = {
  targetLanguages: ['ar', 'en'],
  maxDurationSeconds: DEFAULT_MAX_DURATION_SECONDS,
  minAccuracyThreshold: DEFAULT_MIN_ACCURACY_THRESHOLD,
};

export interface SubTopicUnit {
  unitId: string; // e.g., "p1_u1"
  pageNumber: number; // 1-based
  orderIndex: number; // 1-based sequential order within page
  title: string;
  conceptSummary: string;
  keywordsPrimary: string[];
  keywordsEnglish: string[];
  searchQueries: Record<string, string[]>; // language -> 2-3 targeted short-explainer queries
}

export interface PageUnit {
  pageNumber: number; // 1-based
  mainTopics: string[];
  subTopics: SubTopicUnit[];
}

export interface RelevanceScoreBreakdown {
  semanticAlignment: number; // 0..100 (weight 45%)
  keywordCoverage: number; // 0..100 (weight 25%, 70% title / 30% desc)
  authorityClarity: number; // 0..100 (weight 15%)
  shortFormPacing: number; // 0..100 (weight 15%)
}

export interface ScoredVideo {
  video: CanonicalVideo;
  language: TargetLanguage;
  /** Metadata-based 0..100 integer Relevance Score (not verified scientific accuracy). */
  relevanceScore: number;
  /** @deprecated Backward-compatible alias equal to `relevanceScore`. */
  accuracyScore: number;
  breakdown: RelevanceScoreBreakdown;
  matchedQuery?: string;
  /** True when the matched video is an automatic English cross-language fallback for a non-English session. */
  isFallbackLanguage?: boolean;
  /** Subtle localized note explaining fallback origin (e.g. English educational fallback). */
  fallbackNote?: string;
}

export type SubTopicResolutionState =
  | 'VideoAvailable'
  | 'ConceptFallback'
  | 'Searching'
  | 'SearchFailed'
  | 'NoSuitableVideo';

export type SubTopicSearchFailureCategory =
  | 'QUOTA_EXHAUSTED'
  | 'API_ERROR'
  | 'NETWORK_ERROR'
  | 'TIMEOUT'
  | 'PROVIDER_UNCONFIGURED'
  | 'BUDGET_EXHAUSTED'
  | 'UNSUPPORTED_LANGUAGE'
  | 'NO_SUITABLE_VIDEO';

export type UnitRetrievalStatus =
  | 'OK'
  | 'CACHE_HIT'
  | 'EMPTY_RESULTS'
  | 'QUOTA_EXHAUSTED'
  | 'API_ERROR'
  | 'NETWORK_ERROR'
  | 'PROVIDER_UNCONFIGURED'
  | 'BUDGET_EXHAUSTED'
  | 'UNSUPPORTED_LANGUAGE'
  | 'SEARCHING';

export interface VideoReelFeedItem {
  kind: 'VIDEO_REEL';
  resolutionState?: 'VideoAvailable';
  id: string;
  unitId: string;
  pageNumber: number;
  orderIndex: number;
  subTopic: SubTopicUnit;
  matchedVideosByLang: Record<string, ScoredVideo>;
  activeLanguage: TargetLanguage;
  primaryVideo: ScoredVideo;
}

export interface ConceptFallbackCardItem {
  kind: 'CONCEPT_FALLBACK_CARD';
  resolutionState?: Exclude<SubTopicResolutionState, 'VideoAvailable'>;
  failureCategory?: SubTopicSearchFailureCategory;
  retrievalStatusesByLang?: Record<string, UnitRetrievalStatus>;
  id: string;
  unitId: string;
  pageNumber: number;
  orderIndex: number;
  subTopic: SubTopicUnit;
  attemptedLanguages: TargetLanguage[];
  attemptedMaxDurationSeconds: number;
  reason: string;
}

export type SequentialFeedItem = VideoReelFeedItem | ConceptFallbackCardItem;

export function resolveSubTopicDisplayState(item: SequentialFeedItem): SubTopicResolutionState {
  if (item.kind === 'VIDEO_REEL') return 'VideoAvailable';
  if (item.resolutionState) return item.resolutionState;
  if (item.reason === 'SEARCHING' || item.reason === 'PENDING_DISCOVERY') return 'Searching';
  if (
    item.reason === 'SEARCH_FAILED' ||
    item.reason === 'QUOTA_EXHAUSTED' ||
    item.reason === 'API_ERROR' ||
    item.reason === 'NETWORK_ERROR'
  ) {
    return 'SearchFailed';
  }
  if (item.reason === 'NO_CANDIDATE_MET_RELEVANCE_THRESHOLD' || item.reason === 'NO_SUITABLE_VIDEO') {
    return 'NoSuitableVideo';
  }
  return 'ConceptFallback';
}

export type PageExtractionStatus =
  | 'EXTRACTED'
  | 'EMPTY'
  | 'UNREADABLE'
  | 'NO_EDUCATIONAL_CONTENT'
  | 'EXTRACTION_FAILED';

export interface PageExtractionDiagnostic {
  pageNumber: number; // Exact 1-based page number
  status: PageExtractionStatus;
  charCount: number;
  subTopicCount: number;
  reason?: string;
}

export interface SegmentedPageInput {
  pageNumber: number;
  text: string;
}

export interface PageSegmentationResult {
  pages: SegmentedPageInput[];
  diagnostics: PageExtractionDiagnostic[];
  totalInputPages: number;
  truncatedPageCount: number;
}

export interface ConceptExtractionOutput {
  summary: string;
  difficulty: 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED';
  pages: PageUnit[];
  pageDiagnostics: PageExtractionDiagnostic[];
}

export interface SequentialSessionPlan {
  config: SequentialCurationConfig;
  pages: PageUnit[];
  items: SequentialFeedItem[];
  pageDiagnostics?: PageExtractionDiagnostic[];
  generatedAt: string;
}

export interface VideoCandidateForScoring {
  video: CanonicalVideo;
  likeCount?: number;
  defaultAudioLanguage?: string | null;
  semanticAlignmentHint?: number; // Optional 0..100 signal; bounded by lexical evidence
  privacyStatus?: string | null;
  uploadStatus?: string | null;
  liveBroadcastContent?: string | null;
  isUnavailable?: boolean;
  /** True when candidate was discovered via Stage 3 English YouTube cross-language fallback or Stage 4 English fallback. */
  isFallbackLanguage?: boolean;
  /** Subtle note explaining why a fallback video was selected. */
  fallbackNote?: string;
}

export const WHITELISTED_EDUCATIONAL_CHANNELS: ReadonlySet<string> = new Set([
  'khan academy',
  'khan academy arabic',
  '3blue1brown',
  'fireship',
  'crashcourse',
  'crash course',
  'veritasium',
  'kurzgesagt',
  'kurzgesagt – in a nutshell',
  'ted-ed',
  'mit opencourseware',
  'amoeba sisters',
  'bozeman science',
  'organic chemistry tutor',
  'the organic chemistry tutor',
  'professor dave explains',
  'numberphile',
  'computerphile',
  'neetcode',
  'abdul bari',
  'freecodecamp.org',
  'elzero web school',
  'droos online',
  'دروس أونلاين',
  'نفهم',
  'nafham',
  'مدرسة',
  'madrasa',
  'اكاديمية حسوب',
  'أكاديمية حسوب',
  'حسوب',
  'قناة عين',
  'عين دروس',
  'أحمد أبو زيد',
  'كودزيلا',
  'codezilla',
  'معمل الكيمياء',
  'bioman biology',
  'hhmi biointeractive',
  'fuse school',
  'fuseschool - global education',
  'cognito',
  'freesciencelessons',
  'bytebytego',
  'cs50',
]);

const YOUTUBE_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;

const ARABIC_STOPWORDS = new Set([
  'في',
  'من',
  'إلى',
  'على',
  'عن',
  'مع',
  'هذا',
  'هذه',
  'التي',
  'الذي',
  'التى',
  'الذى',
  'بين',
  'عند',
  'كما',
  'أو',
  'ثم',
  'بعد',
  'قبل',
  'حول',
  'خلال',
  'لأن',
  'التي',
  'يمكن',
  'يتم',
  'تكون',
  'يكون',
  'هي',
  'هو',
  'أن',
  'إن',
  'ما',
  'لا',
  'كل',
  'بشكل',
  'شرح',
  'درس',
  'فيديو',
  'قصير',
  'دقيقة',
]);

const ENGLISH_STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'that',
  'this',
  'with',
  'from',
  'into',
  'about',
  'what',
  'when',
  'where',
  'which',
  'while',
  'your',
  'their',
  'there',
  'these',
  'those',
  'have',
  'has',
  'been',
  'will',
  'more',
  'than',
  'very',
  'just',
  'only',
  'also',
  'such',
  'each',
  'how',
  'why',
  'does',
  'are',
  'was',
  'were',
  'can',
  'video',
  'short',
  'shorts',
  'explained',
  'minutes',
  'minute',
]);

function normalizeArabicLight(text: string): string {
  return text
    .replace(/[\u064B-\u065F\u0670]/g, '') // Strip diacritics
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه');
}

export function tokenizeConceptual(text: string): string[] {
  const cleaned = normalizeArabicLight(normalizeTextNFC(text).toLowerCase())
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((token) => {
      if (token.length < 2) return false;
      if (ENGLISH_STOPWORDS.has(token) || ARABIC_STOPWORDS.has(token)) return false;
      return true;
    });
  return Array.from(new Set(cleaned));
}

export const MIN_MEANINGFUL_PAGE_CHARS = 25;

/**
 * Splits a single oversized paragraph on sentence boundaries so article segmentation
 * never produces an unsplit mega-page or mid-word cut.
 */
function splitLongParagraph(paragraph: string, targetChars: number): string[] {
  if (paragraph.length <= targetChars) return [paragraph];
  const sentences = paragraph
    .split(/(?<=[.!?؟])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (sentences.length <= 1) {
    const chunks: string[] = [];
    for (let i = 0; i < paragraph.length; i += targetChars) {
      chunks.push(paragraph.slice(i, i + targetChars).trim());
    }
    return chunks.filter(Boolean);
  }
  const chunks: string[] = [];
  let current = '';
  for (const sentence of sentences) {
    if (current && current.length + sentence.length + 1 > targetChars) {
      chunks.push(current.trim());
      current = sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

/**
 * Stage 1 — Page Segmentation with exact 1-based page number preservation and per-page diagnostics.
 * When `explicitPages` is provided (e.g. from PDF extraction where index `i` is exact page `i + 1`),
 * empty or unreadable pages are recorded in `diagnostics` WITHOUT shifting subsequent page numbers.
 */
export function segmentDocumentPages(
  text: string,
  explicitPages?: string[] | null,
  options?: {
    targetCharsPerPage?: number;
    maxPages?: number;
    initialDiagnostics?: PageExtractionDiagnostic[];
  },
): PageSegmentationResult {
  const targetCharsPerPage = options?.targetCharsPerPage ?? 1800;
  const maxPages = options?.maxPages ?? 12;
  const initialDiagByPage = new Map<number, PageExtractionDiagnostic>();
  for (const diag of options?.initialDiagnostics ?? []) {
    initialDiagByPage.set(diag.pageNumber, diag);
  }

  if (explicitPages && explicitPages.length > 0) {
    const processablePages: SegmentedPageInput[] = [];
    const diagnostics: PageExtractionDiagnostic[] = [];
    let truncatedPageCount = 0;

    explicitPages.forEach((raw, idx) => {
      const pageNumber = idx + 1;
      const existingDiag = initialDiagByPage.get(pageNumber);
      if (existingDiag && existingDiag.status === 'UNREADABLE') {
        diagnostics.push(existingDiag);
        return;
      }

      const normalized = normalizeTextNFC(raw ?? '');
      const nonWhitespaceLen = normalized.replace(/\s+/g, '').length;

      if (nonWhitespaceLen === 0) {
        diagnostics.push({
          pageNumber,
          status: 'EMPTY',
          charCount: 0,
          subTopicCount: 0,
          reason: existingDiag?.reason ?? 'BLANK_PAGE',
        });
        return;
      }

      if (normalized.length < MIN_MEANINGFUL_PAGE_CHARS) {
        diagnostics.push({
          pageNumber,
          status: 'NO_EDUCATIONAL_CONTENT',
          charCount: normalized.length,
          subTopicCount: 0,
          reason: 'INSUFFICIENT_PAGE_TEXT',
        });
        return;
      }

      if (processablePages.length >= maxPages) {
        truncatedPageCount += 1;
        diagnostics.push({
          pageNumber,
          status: 'NO_EDUCATIONAL_CONTENT',
          charCount: normalized.length,
          subTopicCount: 0,
          reason: 'PAGE_LIMIT_TRUNCATED',
        });
        return;
      }

      processablePages.push({ pageNumber, text: normalized });
    });

    if (processablePages.length > 0 || diagnostics.length > 0) {
      return {
        pages: processablePages,
        diagnostics,
        totalInputPages: explicitPages.length,
        truncatedPageCount,
      };
    }
  }

  const normalized = normalizeTextNFC(text ?? '');
  if (!normalized) {
    return {
      pages: [],
      diagnostics: [],
      totalInputPages: 0,
      truncatedPageCount: 0,
    };
  }

  if (normalized.length <= targetCharsPerPage) {
    return {
      pages: [{ pageNumber: 1, text: normalized }],
      diagnostics: [],
      totalInputPages: 1,
      truncatedPageCount: 0,
    };
  }

  const paragraphs = normalized
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .flatMap((p) => splitLongParagraph(p, targetCharsPerPage));

  const pages: SegmentedPageInput[] = [];
  let buffer = '';

  for (const para of paragraphs) {
    if (buffer && buffer.length + para.length + 2 > targetCharsPerPage) {
      pages.push({ pageNumber: pages.length + 1, text: buffer.trim() });
      buffer = para;
    } else {
      buffer = buffer ? `${buffer}\n\n${para}` : para;
    }
  }
  if (buffer.trim()) {
    pages.push({ pageNumber: pages.length + 1, text: buffer.trim() });
  }

  const kept = pages.slice(0, maxPages);
  const dropped = pages.slice(maxPages);
  const diagnostics: PageExtractionDiagnostic[] = dropped.map((p) => ({
    pageNumber: p.pageNumber,
    status: 'NO_EDUCATIONAL_CONTENT',
    charCount: p.text.length,
    subTopicCount: 0,
    reason: 'PAGE_LIMIT_TRUNCATED',
  }));

  return {
    pages: kept,
    diagnostics,
    totalInputPages: pages.length,
    truncatedPageCount: dropped.length,
  };
}

/**
 * Backward-compatible wrapper returning segmented 1-based pages.
 */
export function segmentTextIntoPages(
  text: string,
  explicitPages?: string[] | null,
  targetCharsPerPage: number = 1800,
  maxPages: number = 12,
): Array<{ pageNumber: number; text: string }> {
  return segmentDocumentPages(text, explicitPages, { targetCharsPerPage, maxPages }).pages;
}

// ============================================================================
// Stage 2 — Strict Gemini Response Validation, Normalization & Deduplication
// ============================================================================

const CoercedStringItemSchema = z
  .union([z.string(), z.number()])
  .transform((val) => normalizeTextNFC(String(val)).trim());

export const GeminiRawSubTopicSchema = z.object({
  unitId: z.string().optional(),
  orderIndex: z.coerce.number().int().positive().optional(),
  title: z
    .string()
    .transform((s) => normalizeTextNFC(s).trim())
    .optional(),
  conceptSummary: z
    .string()
    .transform((s) => normalizeTextNFC(s).trim())
    .optional(),
  keywordsPrimary: z.array(CoercedStringItemSchema).optional(),
  keywordsEnglish: z.array(CoercedStringItemSchema).optional(),
  searchQueries: z
    .object({
      ar: z.array(CoercedStringItemSchema).optional(),
      en: z.array(CoercedStringItemSchema).optional(),
      ru: z.array(CoercedStringItemSchema).optional(),
    })
    .passthrough()
    .optional(),
});

export const GeminiRawPageSchema = z.object({
  pageNumber: z.coerce.number().int().positive(),
  mainTopics: z.array(CoercedStringItemSchema).optional(),
  subTopics: z.array(GeminiRawSubTopicSchema),
});

export const GeminiSequentialBatchResponseSchema = z.object({
  summary: z.string().optional(),
  difficulty: z.enum(['BEGINNER', 'INTERMEDIATE', 'ADVANCED']).optional(),
  pages: z.array(GeminiRawPageSchema),
});

export type GeminiRawSubTopic = z.infer<typeof GeminiRawSubTopicSchema>;
export type GeminiSequentialBatchResponse = z.infer<typeof GeminiSequentialBatchResponseSchema>;

const PLACEHOLDER_TITLE_PATTERN =
  /^(n\/a|none|null|undefined|untitled|topic|subtopic|concept|section|page\s*\d+|صفحة\s*\d+|بدون عنوان|غير محدد)$/i;

const MAX_SEARCH_QUERY_CHARS = 72;
const MAX_SEARCH_QUERY_WORDS = 9;

export function safeParseJsonPayload(
  rawText: string,
): { ok: true; data: unknown } | { ok: false; error: 'EMPTY_AI_RESPONSE' | 'INVALID_JSON' } {
  const trimmed = (rawText ?? '').trim();
  if (!trimmed) {
    return { ok: false, error: 'EMPTY_AI_RESPONSE' };
  }

  let candidate = trimmed;
  const fenceMatch = candidate.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenceMatch && fenceMatch[1]) {
    candidate = fenceMatch[1].trim();
  }

  try {
    return { ok: true, data: JSON.parse(candidate) };
  } catch {
    return { ok: false, error: 'INVALID_JSON' };
  }
}

function normalizeComparisonKey(text: string): string {
  return normalizeArabicLight(normalizeTextNFC(text).toLowerCase())
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Strips all leading bullets, list markers, symbols, and numbering (`•`, `-`, `*`, `1.`, `1)`, `▪`, `▸`, `I.`, `١.`, etc.)
 * as well as stray quotes and trailing punctuation from extracted slide/document concept titles.
 */
export function sanitizeConceptTitle(raw: string, maxChars: number = 110): string {
  let cleaned = normalizeTextNFC(String(raw ?? ''))
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\[(?:note\s*\d+|\d+|citation\s+needed|edit)\]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Iteratively peel nested leading bullets, numbering, and list markers (e.g. "1. • - Computer Vision")
  let previous = '';
  while (cleaned && cleaned !== previous) {
    previous = cleaned;
    cleaned = cleaned
      .replace(/^[\s"'`“”‘’•●○▪▫▸▹►▻‣◦❖➤➢✓✔✗★☆→⇒\-–—*+#|]+/u, '')
      .replace(/^(?:\(\s*[\d٠-٩a-zA-Z]{1,3}\s*\)|\[\s*[\d٠-٩a-zA-Z]{1,3}\s*\])\s*/u, '')
      .replace(/^(?:[\d٠-٩]+(?:\.[\d٠-٩]+)*|[IVXivx]{1,4}|[a-zA-Z])[.):\-]\s+/u, '')
      .replace(/^(?:chapter|section|unit|slide|part|lesson|module|الفصل|الدرس|الوحدة|القسم)\s+[\d٠-٩]+[.:)\-\s]+/iu, '')
      .trim();
  }

  cleaned = cleaned
    .replace(/[\s"'`“”‘’]+$/u, '')
    .replace(/[:\-–—;،,]+$/u, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return cleaned.slice(0, maxChars).trim();
}

const TRUNCATED_SINGLE_WORD_EXPANSIONS: Record<
  string,
  { expandedEn: string; defaultParentEn: string; arabicTerm: string }
> = {
  supervised: {
    expandedEn: 'Supervised Learning',
    defaultParentEn: 'Machine Learning',
    arabicTerm: 'التعلم الخاضع للإشراف',
  },
  unsupervised: {
    expandedEn: 'Unsupervised Learning',
    defaultParentEn: 'Machine Learning',
    arabicTerm: 'التعلم غير الخاضع للإشراف',
  },
  reinforcement: {
    expandedEn: 'Reinforcement Learning',
    defaultParentEn: 'Machine Learning',
    arabicTerm: 'التعلم المعزز',
  },
  'semi-supervised': {
    expandedEn: 'Semi-Supervised Learning',
    defaultParentEn: 'Machine Learning',
    arabicTerm: 'التعلم شبه الخاضع للإشراف',
  },
  robotics: {
    expandedEn: 'Robotics',
    defaultParentEn: 'Artificial Intelligence',
    arabicTerm: 'الروبوتات والذكاء الاصطناعي',
  },
  classification: {
    expandedEn: 'Classification',
    defaultParentEn: 'Machine Learning',
    arabicTerm: 'التصنيف في تعلم الآلة',
  },
  regression: {
    expandedEn: 'Regression',
    defaultParentEn: 'Machine Learning',
    arabicTerm: 'الانحدار في تعلم الآلة',
  },
  clustering: {
    expandedEn: 'Clustering',
    defaultParentEn: 'Machine Learning',
    arabicTerm: 'التجميع في تعلم الآلة',
  },
  nlp: {
    expandedEn: 'Natural Language Processing NLP',
    defaultParentEn: 'Artificial Intelligence',
    arabicTerm: 'معالجة اللغات الطبيعية',
  },
  ani: {
    expandedEn: 'Narrow AI ANI',
    defaultParentEn: 'Artificial Intelligence',
    arabicTerm: 'الذكاء الاصطناعي الضيق',
  },
  agi: {
    expandedEn: 'Artificial General Intelligence AGI',
    defaultParentEn: 'Artificial Intelligence',
    arabicTerm: 'الذكاء الاصطناعي العام',
  },
  asi: {
    expandedEn: 'Artificial Superintelligence ASI',
    defaultParentEn: 'Artificial Intelligence',
    arabicTerm: 'الذكاء الاصطناعي الفائق',
  },
  cnn: {
    expandedEn: 'Convolutional Neural Networks CNN',
    defaultParentEn: 'Deep Learning',
    arabicTerm: 'الشبكات العصبية الالتفافية',
  },
  rnn: {
    expandedEn: 'Recurrent Neural Networks RNN',
    defaultParentEn: 'Deep Learning',
    arabicTerm: 'الشبكات العصبية المتكررة',
  },
  gan: {
    expandedEn: 'Generative Adversarial Networks GAN',
    defaultParentEn: 'Deep Learning',
    arabicTerm: 'الشبكات التوليدية التنافسية',
  },
  llm: {
    expandedEn: 'Large Language Models LLM',
    defaultParentEn: 'Artificial Intelligence',
    arabicTerm: 'النماذج اللغوية الكبيرة',
  },
};

const KNOWN_EN_TO_AR_GLOSSARY: Array<{
  pattern: RegExp;
  arCore: string;
  arBroad: string;
  canonicalEn: string;
  shortTag?: string;
}> = [
  {
    pattern: /\b(narrow\s+ai|weak\s+ai|ani)\b/i,
    arCore: 'الذكاء الاصطناعي الضيق',
    arBroad: 'أنواع الذكاء الاصطناعي',
    canonicalEn: 'Narrow AI ANI',
    shortTag: 'Narrow AI',
  },
  {
    pattern: /\b(general\s+ai|strong\s+ai|agi|artificial\s+general\s+intelligence)\b/i,
    arCore: 'الذكاء الاصطناعي العام',
    arBroad: 'أنواع الذكاء الاصطناعي',
    canonicalEn: 'General AI AGI',
    shortTag: 'General AI',
  },
  {
    pattern: /\b(super\s*ai|superintelligence|asi)\b/i,
    arCore: 'الذكاء الاصطناعي الفائق',
    arBroad: 'أنواع الذكاء الاصطناعي',
    canonicalEn: 'Super AI ASI',
    shortTag: 'ASI',
  },
  {
    pattern: /\b(supervised(?:\s+learning)?)\b/i,
    arCore: 'التعلم الخاضع للإشراف',
    arBroad: 'أنواع تعلم الآلة',
    canonicalEn: 'Supervised Learning',
    shortTag: 'Supervised Learning',
  },
  {
    pattern: /\b(unsupervised(?:\s+learning)?)\b/i,
    arCore: 'التعلم غير الخاضع للإشراف',
    arBroad: 'أنواع تعلم الآلة',
    canonicalEn: 'Unsupervised Learning',
    shortTag: 'Unsupervised Learning',
  },
  {
    pattern: /\b(reinforcement(?:\s+learning)?)\b/i,
    arCore: 'التعلم المعزز',
    arBroad: 'أنواع تعلم الآلة',
    canonicalEn: 'Reinforcement Learning',
    shortTag: 'Reinforcement Learning',
  },
  {
    pattern: /\b(computer\s+vision)\b/i,
    arCore: 'الرؤية الحاسوبية',
    arBroad: 'الرؤية الحاسوبية في الذكاء الاصطناعي',
    canonicalEn: 'Computer Vision',
    shortTag: 'Computer Vision',
  },
  {
    pattern: /\b(robotics?)\b/i,
    arCore: 'الروبوتات والذكاء الاصطناعي',
    arBroad: 'الروبوتات في الذكاء الاصطناعي',
    canonicalEn: 'Robotics in Artificial Intelligence',
    shortTag: 'Robotics',
  },
  {
    pattern: /\b(expert\s+systems?)\b/i,
    arCore: 'الأنظمة الخبيرة',
    arBroad: 'الأنظمة الخبيرة في الذكاء الاصطناعي',
    canonicalEn: 'Expert Systems in AI',
    shortTag: 'Expert Systems',
  },
  {
    pattern: /\b(natural\s+language\s+processing|nlp)\b/i,
    arCore: 'معالجة اللغات الطبيعية',
    arBroad: 'معالجة اللغات الطبيعية في الذكاء الاصطناعي',
    canonicalEn: 'Natural Language Processing NLP',
    shortTag: 'NLP',
  },
  {
    pattern: /\b(deep\s+learning)\b/i,
    arCore: 'التعلم العميق',
    arBroad: 'التعلم العميق والشبكات العصبية',
    canonicalEn: 'Deep Learning',
    shortTag: 'Deep Learning',
  },
  {
    pattern: /\b(machine\s+learning)\b/i,
    arCore: 'تعلم الآلة',
    arBroad: 'تعلم الآلة والذكاء الاصطناعي',
    canonicalEn: 'Machine Learning',
    shortTag: 'Machine Learning',
  },
  {
    pattern: /\b(neural\s+networks?)\b/i,
    arCore: 'الشبكات العصبية',
    arBroad: 'الشبكات العصبية الاصطناعية',
    canonicalEn: 'Neural Networks',
    shortTag: 'Neural Networks',
  },
];

const ACADEMIC_HEADING_NOISE_REGEX =
  /\b(functional\s+limitations|limitations\s+of|limitations|comparison\s+between|comparison\s+of|comparison|characteristics\s+of|characteristics|implications\s+of|implications|overview\s+of|overview|introduction\s+to|fundamentals\s+of|principles\s+of|concepts\s+of|analysis\s+of|study\s+of|taxonomy\s+of|classification\s+of|types\s+of\s+functional|in\s+detail|summary\s+of)\b/gi;

function stripAcademicFluff(text: string): string {
  return sanitizeConceptTitle(text)
    .replace(ACADEMIC_HEADING_NOISE_REGEX, ' ')
    .replace(/\b(and\s+its|its|their|the|of|for)\s*$/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function resolveBestParentContext(
  parentTopic?: string,
  contextAnchors?: string[],
): string {
  const candidates = [parentTopic ?? '', ...(contextAnchors ?? [])]
    .map((c) => sanitizeConceptTitle(c, 48))
    .filter((c) => c.length >= 2 && !PLACEHOLDER_TITLE_PATTERN.test(c));
  return candidates[0] ?? '';
}

/**
 * Prevents ambiguous or truncated single-word concept searches (e.g., "Supervised", "Robotics")
 * by expanding known truncated terms and attaching the parent document/chapter topic.
 */
export function enrichAmbiguousConceptTitle(
  rawTitle: string,
  options?: {
    parentTopic?: string;
    contextAnchors?: string[];
    keywordsEnglish?: string[];
  },
): {
  displayTitle: string;
  enrichedSearchTitle: string;
  coreEnglishConcept: string;
  arabicEquivalent?: string;
} {
  const displayTitle = sanitizeConceptTitle(rawTitle);
  const parent = resolveBestParentContext(options?.parentTopic, options?.contextAnchors);
  const words = displayTitle.split(/\s+/).filter(Boolean);
  const lower = displayTitle.toLowerCase();

  const knownSingle = TRUNCATED_SINGLE_WORD_EXPANSIONS[lower];
  if (knownSingle) {
    const contextAnchor =
      parent &&
      !knownSingle.expandedEn.toLowerCase().includes(parent.toLowerCase()) &&
      !parent.toLowerCase().includes(lower)
        ? parent
        : knownSingle.defaultParentEn;
    const enriched =
      lower === 'robotics'
        ? `${knownSingle.expandedEn} in ${contextAnchor}`
        : `${knownSingle.expandedEn} ${contextAnchor}`;
    return {
      displayTitle,
      enrichedSearchTitle: enriched.replace(/\s+/g, ' ').trim(),
      coreEnglishConcept: knownSingle.expandedEn,
      arabicEquivalent: knownSingle.arabicTerm,
    };
  }

  // Single-word or very short ambiguous title: ALWAYS attach parent document/chapter topic
  if (words.length <= 1) {
    const engKeywordExpansion = (options?.keywordsEnglish ?? [])
      .map((k) => sanitizeConceptTitle(k, 50))
      .find(
        (k) =>
          k.split(/\s+/).length >= 2 &&
          k.toLowerCase().includes(lower) &&
          detectTextLanguage(k).latinRatio >= 0.45,
      );
    const base = engKeywordExpansion ?? displayTitle;
    if (parent && !base.toLowerCase().includes(parent.toLowerCase())) {
      const connector =
        detectTextLanguage(base).latinRatio >= 0.5 && detectTextLanguage(parent).latinRatio >= 0.5
          ? ' '
          : ' ';
      return {
        displayTitle,
        enrichedSearchTitle: `${base}${connector}${parent}`.replace(/\s+/g, ' ').trim(),
        coreEnglishConcept: base,
      };
    }
    return {
      displayTitle,
      enrichedSearchTitle: base,
      coreEnglishConcept: base,
    };
  }

  const engHit = KNOWN_EN_TO_AR_GLOSSARY.find((entry) => entry.pattern.test(displayTitle));
  return {
    displayTitle,
    enrichedSearchTitle: displayTitle,
    coreEnglishConcept: engHit?.shortTag ?? displayTitle,
    arabicEquivalent: engHit?.arCore,
  };
}

/**
 * Simplifies overly academic or wordy slide headings into natural YouTube queries across
 * Stage 1 (hybrid Arabic), Stage 2 (broadened Arabic), Stage 3 (focused English), and Stage 4 (alt providers).
 */
export function simplifyAcademicHeadingToQueries(
  rawTitle: string,
  options?: {
    parentTopic?: string;
    contextAnchors?: string[];
    keywordsPrimary?: string[];
    keywordsEnglish?: string[];
  },
): {
  arHybrid: string[];
  arBroadened: string[];
  enFocused: string[];
  enBroadened: string[];
} {
  const sanitized = sanitizeConceptTitle(rawTitle);
  const parent = resolveBestParentContext(options?.parentTopic, options?.contextAnchors);
  const enriched = enrichAmbiguousConceptTitle(sanitized, options);

  const arHybrid: string[] = [];
  const arBroadened: string[] = [];
  const enFocused: string[] = [];
  const enBroadened: string[] = [];

  // 1) Comparison headings: "Narrow AI vs General AI Comparison", "Comparison between X and Y"
  const vsMatch =
    sanitized.match(/^(.+?)\s+(?:vs\.?|versus|compared\s+to|مقابل)\s+(.+)$/i) ||
    sanitized.match(/^(?:comparison|difference|differences)\s+(?:between|of)\s+(.+?)\s+(?:and|&|و)\s+(.+)$/i);

  if (vsMatch) {
    const leftRaw = stripAcademicFluff(vsMatch[1] ?? '');
    const rightRaw = stripAcademicFluff(vsMatch[2] ?? '');
    const leftClean = enrichAmbiguousConceptTitle(leftRaw, options).coreEnglishConcept || leftRaw;
    const rightClean = enrichAmbiguousConceptTitle(rightRaw, options).coreEnglishConcept || rightRaw;
    const isAiTypesComparison =
      /\b(narrow\s+ai|ani|weak\s+ai)\b/i.test(`${leftRaw} ${rightRaw}`) &&
      /\b(general\s+ai|agi|strong\s+ai|super\s*ai|asi)\b/i.test(`${leftRaw} ${rightRaw}`);

    if (isAiTypesComparison) {
      arHybrid.push(
        'الفرق بين انواع الذكاء الاصطناعي ANI AGI',
        'الفرق بين Narrow AI و General AI بالعربي',
        'شرح انواع الذكاء الاصطناعي ANI AGI ASI',
      );
      arBroadened.push('أنواع الذكاء الاصطناعي', 'الذكاء الاصطناعي الضيق والعام');
      enFocused.push(
        `${leftRaw} vs ${rightRaw} explained`,
        'ANI vs AGI Narrow AI vs General AI explained',
        `${leftRaw} vs ${rightRaw}`,
      );
      enBroadened.push('Narrow AI vs General AI', 'types of artificial intelligence ANI AGI');
    } else {
      arHybrid.push(
        `الفرق بين ${leftClean} و ${rightClean} بالعربي`,
        `شرح ${leftClean} vs ${rightClean}`,
        `مقارنة ${leftClean} و ${rightClean}`,
      );
      const leftGloss = KNOWN_EN_TO_AR_GLOSSARY.find((g) => g.pattern.test(leftClean));
      const rightGloss = KNOWN_EN_TO_AR_GLOSSARY.find((g) => g.pattern.test(rightClean));
      if (leftGloss && rightGloss) {
        arBroadened.push(`الفرق بين ${leftGloss.arCore} و ${rightGloss.arCore}`);
        if (leftGloss.arBroad) arBroadened.push(leftGloss.arBroad);
      } else if (parent && detectTextLanguage(parent).arabicRatio >= 0.2) {
        arBroadened.push(`شرح ${parent}`);
      } else {
        arBroadened.push(`الفرق بين ${leftClean} و ${rightClean}`);
      }
      enFocused.push(
        `${leftClean} vs ${rightClean} explained`,
        `difference between ${leftClean} and ${rightClean}`,
        `${leftClean} vs ${rightClean}`,
      );
      enBroadened.push(`${leftClean} vs ${rightClean}`, `${leftClean} ${rightClean} ${parent}`.trim());
    }
  } else {
    // 2) Academic/Limitations/Overview headings & standard concepts
    const stripped = stripAcademicFluff(sanitized);
    const strippedEnriched = enrichAmbiguousConceptTitle(stripped || sanitized, options);
    const hasAcademicFluff = stripped.length >= 2 && stripped.toLowerCase() !== sanitized.toLowerCase();
    const glossMatch = KNOWN_EN_TO_AR_GLOSSARY.find(
      (g) => g.pattern.test(sanitized) || g.pattern.test(stripped) || g.pattern.test(enriched.enrichedSearchTitle),
    );

    const engTerm =
      glossMatch?.shortTag ??
      (detectTextLanguage(strippedEnriched.coreEnglishConcept).latinRatio >= 0.45
        ? strippedEnriched.coreEnglishConcept
        : (options?.keywordsEnglish ?? []).find((k) => detectTextLanguage(k).latinRatio >= 0.45) ??
          strippedEnriched.enrichedSearchTitle);

    const engAnchored =
      parent &&
      detectTextLanguage(parent).latinRatio >= 0.45 &&
      !strippedEnriched.enrichedSearchTitle.toLowerCase().includes(parent.toLowerCase()) &&
      strippedEnriched.enrichedSearchTitle.split(/\s+/).length <= 2
        ? `${strippedEnriched.enrichedSearchTitle} ${parent}`
        : strippedEnriched.enrichedSearchTitle;

    if (glossMatch) {
      // Natural hybrid Arabic combining Arabic explainer phrase + canonical English technical term
      if (hasAcademicFluff && /\b(narrow\s+ai|ani)\b/i.test(sanitized)) {
        arHybrid.push(
          `${glossMatch.arCore} ${glossMatch.shortTag ?? 'Narrow AI'}`,
          `شرح ${glossMatch.canonicalEn} بالعربي`,
          `ما هو ${glossMatch.arCore}`,
        );
        enFocused.push(
          `What is ${glossMatch.canonicalEn}`,
          `${glossMatch.shortTag ?? 'Narrow AI'} explained`,
          `${glossMatch.shortTag ?? 'Narrow AI'} limitations explained`,
        );
      } else {
        arHybrid.push(
          `شرح ${engTerm} بالعربي`,
          `ما هو ${engTerm}`,
          `${glossMatch.arCore} ${engTerm} شرح`,
        );
        enFocused.push(
          `${engAnchored} explained`,
          `What is ${glossMatch.canonicalEn}`,
          `${engTerm} in AI explained`,
        );
      }
      arBroadened.push(glossMatch.arCore, glossMatch.arBroad);
      enBroadened.push(glossMatch.canonicalEn, engAnchored);
    } else {
      const arTitle =
        detectTextLanguage(sanitized).arabicRatio >= 0.2
          ? sanitized
          : (options?.keywordsPrimary ?? []).find((k) => detectTextLanguage(k).arabicRatio >= 0.2) ?? '';
      const latinCore =
        detectTextLanguage(engTerm).latinRatio >= 0.45 ? engTerm : '';

      if (arTitle && latinCore && !arTitle.toLowerCase().includes(latinCore.toLowerCase())) {
        arHybrid.push(
          `شرح ${arTitle} ${latinCore} بالعربي`,
          `ما هو ${latinCore}`,
          `${arTitle} ${latinCore} شرح مبسط`,
        );
        arBroadened.push(`شرح ${arTitle}`, parent ? `شرح ${arTitle} ${parent}` : `ما هو ${arTitle}`);
      } else if (latinCore) {
        arHybrid.push(
          `شرح ${latinCore} بالعربي`,
          `ما هو ${latinCore}`,
          `${latinCore} شرح مبسط`,
        );
        arBroadened.push(
          parent ? `شرح ${latinCore} ${parent}` : `شرح ${latinCore}`,
          `ما هو ${engAnchored}`,
        );
      } else {
        arHybrid.push(
          `شرح ${sanitized} بالعربي`,
          `ما هو ${sanitized}`,
          `${sanitized} شرح مبسط`,
        );
        arBroadened.push(parent ? `شرح ${sanitized} ${parent}` : `مفهوم ${sanitized}`);
      }

      const cleanEnTarget = latinCore ? engAnchored : sanitized;
      enFocused.push(
        `${cleanEnTarget} explained`,
        `What is ${cleanEnTarget}`,
        `${cleanEnTarget} tutorial`,
      );
      enBroadened.push(cleanEnTarget, latinCore || sanitized);
    }
  }

  return {
    arHybrid: dedupeQueries(
      arHybrid.map((q) => sanitizeSearchQuery(q, 'ar')).filter((q): q is string => Boolean(q)),
      3,
    ),
    arBroadened: dedupeQueries(
      arBroadened.map((q) => sanitizeSearchQuery(q, 'ar')).filter((q): q is string => Boolean(q)),
      3,
    ),
    enFocused: dedupeQueries(
      enFocused.map((q) => sanitizeSearchQuery(q, 'en')).filter((q): q is string => Boolean(q)),
      3,
    ),
    enBroadened: dedupeQueries(
      enBroadened.map((q) => sanitizeSearchQuery(q, 'en')).filter((q): q is string => Boolean(q)),
      3,
    ),
  };
}

function cleanKeywordList(items: string[] | undefined, maxCount: number = 6): string[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const item of items) {
    const trimmed = sanitizeConceptTitle(String(item ?? ''), 64);
    if (trimmed.length < 2 || PLACEHOLDER_TITLE_PATTERN.test(trimmed)) continue;
    const key = normalizeComparisonKey(trimmed);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    cleaned.push(trimmed);
    if (cleaned.length >= maxCount) break;
  }
  return cleaned;
}

/**
 * Sanitizes a single YouTube search query to enforce conciseness (<= 72 chars, <= 9 words),
 * remove noisy formatting, and respect the requested target language while allowing embedded
 * English technical terms inside Arabic queries.
 */
export function sanitizeSearchQuery(rawQuery: string, language: TargetLanguage): string | null {
  let cleaned = normalizeTextNFC(String(rawQuery ?? ''))
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/^[\s"'`“”‘’•\-*]+|[\s"'`“”‘’]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (cleaned.length < 3) return null;

  // Enforce concise word and character caps without chopping inside a word
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length > MAX_SEARCH_QUERY_WORDS) {
    cleaned = words.slice(0, MAX_SEARCH_QUERY_WORDS).join(' ');
  }
  if (cleaned.length > MAX_SEARCH_QUERY_CHARS) {
    const sliced = cleaned.slice(0, MAX_SEARCH_QUERY_CHARS);
    const lastSpace = sliced.lastIndexOf(' ');
    cleaned = (lastSpace >= 20 ? sliced.slice(0, lastSpace) : sliced).trim();
  }

  const nonHashtagTokens = cleaned
    .split(/\s+/)
    .filter((w) => !w.startsWith('#') && w.replace(/[^\p{L}\p{N}]/gu, '').length >= 2);
  if (nonHashtagTokens.length === 0) return null;

  const langCheck = detectTextLanguage(cleaned);
  if (language === 'en') {
    // Reject Arabic/Cyrillic-script leakage in English queries; require Latin characters
    if (langCheck.arabicRatio >= 0.2 || langCheck.cyrillicRatio >= 0.2 || langCheck.latinRatio < 0.45) {
      return null;
    }
  } else if (language === 'ru') {
    // Russian queries may embed English technical terminology (e.g., "ASP.NET Core MVC объяснение")
    if (langCheck.cyrillicRatio < 0.15) {
      return null;
    }
  } else {
    // Arabic queries may embed English technical terminology (e.g., "البحث الثنائي Binary Search شرح قصير"),
    // so require meaningful Arabic presence instead of rejecting English technical tokens.
    if (langCheck.arabicRatio < 0.15) {
      return null;
    }
  }

  return cleaned;
}

function dedupeQueries(queries: string[], limit: number = 3): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const q of queries) {
    const key = normalizeComparisonKey(q);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(q);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Normalizes and validates search queries strictly for the requested `targetLanguages`,
 * preserving English technical terminology and filling gaps deterministically.
 */
export function normalizeSubTopicSearchQueries(
  subTopic: Pick<SubTopicUnit, 'title' | 'keywordsPrimary' | 'keywordsEnglish'>,
  rawQueries: Record<string, unknown> | undefined,
  targetLanguages: TargetLanguage[],
): Record<string, string[]> {
  const langs: TargetLanguage[] =
    targetLanguages.length > 0 ? Array.from(new Set(targetLanguages)) : ['ar', 'en'];
  const normalized: Record<string, string[]> = {};

  for (const lang of langs) {
    const rawCandidate = rawQueries?.[lang];
    const rawList = Array.isArray(rawCandidate) ? rawCandidate : [];
    const sanitized = dedupeQueries(
      rawList
        .map((q) => sanitizeSearchQuery(String(q ?? ''), lang))
        .filter((q): q is string => Boolean(q)),
      3,
    );

    const engTerm = subTopic.keywordsEnglish.find(
      (kw) => detectTextLanguage(kw).latinRatio >= 0.5 && kw.length >= 2,
    );

    // Ensure English technical terminology is preserved in at least one query when available
    if (
      engTerm &&
      sanitized.length > 0 &&
      !sanitized.some((q) => q.toLowerCase().includes(engTerm.toLowerCase()))
    ) {
      const enriched =
        lang === 'en'
          ? sanitizeSearchQuery(`${engTerm} explained simply #shorts`, 'en')
          : sanitizeSearchQuery(
              `${subTopic.keywordsPrimary[0] ?? subTopic.title} ${engTerm} شرح قصير`,
              'ar',
            );
      if (enriched) {
        sanitized.splice(Math.min(1, sanitized.length), 0, enriched);
      }
    }

    const dedupedSanitized = dedupeQueries(sanitized, 3);
    if (dedupedSanitized.length >= 2) {
      normalized[lang] = dedupedSanitized;
    } else {
      const unitStub: SubTopicUnit = {
        unitId: 'tmp',
        pageNumber: 1,
        orderIndex: 1,
        title: subTopic.title,
        conceptSummary: '',
        keywordsPrimary: subTopic.keywordsPrimary,
        keywordsEnglish: subTopic.keywordsEnglish,
        searchQueries: { [lang]: dedupedSanitized },
      };
      normalized[lang] = buildTargetedSubTopicQueries(unitStub, lang);
    }
  }

  return normalized;
}

/**
 * Validates and normalizes a single raw Gemini sub-topic.
 * Returns `null` if title or conceptSummary is missing/invalid — NEVER fabricates misleading content.
 */
export function normalizeSubTopicUnit(
  raw: GeminiRawSubTopic,
  expectedPageNumber: number,
  orderIndex: number,
  targetLanguages: TargetLanguage[],
): SubTopicUnit | null {
  const title = sanitizeConceptTitle(raw.title ?? '', 110);

  if (title.length < 3 || PLACEHOLDER_TITLE_PATTERN.test(title)) {
    return null;
  }

  const conceptSummary = normalizeTextNFC(raw.conceptSummary ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 420);

  const summaryWords = conceptSummary.split(/\s+/).filter((w) => w.length >= 2);
  if (conceptSummary.length < 15 || summaryWords.length < 3) {
    return null;
  }

  const keywordsPrimary = cleanKeywordList(raw.keywordsPrimary, 6);
  const rawEnglish = cleanKeywordList(raw.keywordsEnglish, 6);
  // Prefer genuinely Latin/English technical terms first while keeping any technical symbols
  const latinEnglish = rawEnglish.filter((kw) => detectTextLanguage(kw).latinRatio >= 0.4);
  const keywordsEnglish =
    latinEnglish.length > 0
      ? latinEnglish
      : rawEnglish.length > 0
        ? rawEnglish
        : detectTextLanguage(title).latinRatio >= 0.5
          ? [title]
          : [];

  const finalPrimary = keywordsPrimary.length > 0 ? keywordsPrimary : [title];
  const finalEnglish = keywordsEnglish.length > 0 ? keywordsEnglish : [title];

  const searchQueries = normalizeSubTopicSearchQueries(
    {
      title,
      keywordsPrimary: finalPrimary,
      keywordsEnglish: finalEnglish,
    },
    raw.searchQueries,
    targetLanguages,
  );

  return {
    unitId: `p${expectedPageNumber}_u${orderIndex}`,
    pageNumber: expectedPageNumber,
    orderIndex,
    title,
    conceptSummary,
    keywordsPrimary: finalPrimary,
    keywordsEnglish: finalEnglish,
    searchQueries,
  };
}

function tokenJaccardAndContainment(
  tokensA: string[],
  tokensB: string[],
): { jaccard: number; containment: number } {
  if (tokensA.length === 0 || tokensB.length === 0) {
    return { jaccard: 0, containment: 0 };
  }
  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  let intersection = 0;
  for (const t of setA) {
    if (setB.has(t)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return {
    jaccard: union > 0 ? intersection / union : 0,
    containment: intersection / Math.min(setA.size, setB.size),
  };
}

/**
 * Context-aware concept deduplication:
 * Removes genuinely repeated sub-topics (same/near-identical title AND high explanation overlap),
 * while PRESERVING concepts that share a term or title but teach distinct explanations/contexts
 * (e.g., definition on Page 1 vs. complexity proof or practical comparison on Page 4).
 */
export function deduplicateSubTopicsContextAware(units: SubTopicUnit[]): SubTopicUnit[] {
  const kept: SubTopicUnit[] = [];

  for (const candidate of units) {
    const candTitleKey = normalizeComparisonKey(candidate.title);
    const candTitleTokens = tokenizeConceptual(candidate.title);
    const candSummaryTokens = tokenizeConceptual(candidate.conceptSummary);

    let duplicateIndex = -1;
    for (let i = 0; i < kept.length; i++) {
      const existing = kept[i]!;
      const existingTitleKey = normalizeComparisonKey(existing.title);
      const existingTitleTokens = tokenizeConceptual(existing.title);
      const existingSummaryTokens = tokenizeConceptual(existing.conceptSummary);

      const exactTitleMatch = candTitleKey.length > 0 && candTitleKey === existingTitleKey;
      const titleOverlap = tokenJaccardAndContainment(candTitleTokens, existingTitleTokens);
      const titlesEquivalent = exactTitleMatch || titleOverlap.jaccard >= 0.85;

      if (!titlesEquivalent) continue;

      const summaryOverlap = tokenJaccardAndContainment(candSummaryTokens, existingSummaryTokens);
      const sameExplanationContext =
        summaryOverlap.jaccard >= 0.55 || summaryOverlap.containment >= 0.72;

      if (sameExplanationContext) {
        duplicateIndex = i;
        break;
      }
    }

    if (duplicateIndex === -1) {
      kept.push(candidate);
    } else {
      // Keep the earlier page occurrence, unless same page has a strictly richer valid explanation
      const existing = kept[duplicateIndex]!;
      if (
        existing.pageNumber === candidate.pageNumber &&
        candidate.conceptSummary.length > existing.conceptSummary.length + 20
      ) {
        kept[duplicateIndex] = {
          ...candidate,
          orderIndex: existing.orderIndex,
          unitId: existing.unitId,
        };
      }
    }
  }

  return kept;
}

export interface SequentialBatchValidationResult {
  ok: boolean;
  summary: string;
  difficulty?: 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED';
  pages: PageUnit[];
  pageDiagnostics: PageExtractionDiagnostic[];
  errorCode?: 'EMPTY_AI_RESPONSE' | 'INVALID_JSON' | 'SCHEMA_VALIDATION_FAILED' | 'MALFORMED_SUBTOPICS';
  errorDetail?: string;
}

/**
 * Validates, parses, and normalizes a raw Gemini sequential batch response.
 * Strictly distinguishes legitimate non-educational pages (`NO_EDUCATIONAL_CONTENT`)
 * from malformed or incomplete AI responses (`EXTRACTION_FAILED` / `ok: false`).
 */
export function validateAndNormalizeSequentialBatch(
  rawText: string,
  expectedPages: SegmentedPageInput[],
  targetLanguages: TargetLanguage[],
): SequentialBatchValidationResult {
  const parsedJson = safeParseJsonPayload(rawText);
  if (!parsedJson.ok) {
    return {
      ok: false,
      summary: '',
      pages: [],
      pageDiagnostics: expectedPages.map((p) => ({
        pageNumber: p.pageNumber,
        status: 'EXTRACTION_FAILED',
        charCount: p.text.length,
        subTopicCount: 0,
        reason: parsedJson.error,
      })),
      errorCode: parsedJson.error,
      errorDetail: parsedJson.error,
    };
  }

  const schemaCheck = GeminiSequentialBatchResponseSchema.safeParse(parsedJson.data);
  if (!schemaCheck.success) {
    const detail = schemaCheck.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join('.') || 'root'}: ${i.message}`)
      .join('; ');
    return {
      ok: false,
      summary: '',
      pages: [],
      pageDiagnostics: expectedPages.map((p) => ({
        pageNumber: p.pageNumber,
        status: 'EXTRACTION_FAILED',
        charCount: p.text.length,
        subTopicCount: 0,
        reason: 'SCHEMA_VALIDATION_FAILED',
      })),
      errorCode: 'SCHEMA_VALIDATION_FAILED',
      errorDetail: detail,
    };
  }

  const payload = schemaCheck.data;
  const rawPageByNumber = new Map<number, z.infer<typeof GeminiRawPageSchema>>();
  for (const rawPage of payload.pages) {
    if (!rawPageByNumber.has(rawPage.pageNumber)) {
      rawPageByNumber.set(rawPage.pageNumber, rawPage);
    }
  }

  const normalizedPages: PageUnit[] = [];
  const pageDiagnostics: PageExtractionDiagnostic[] = [];
  let failedPageCount = 0;

  for (const expected of expectedPages) {
    const matched = rawPageByNumber.get(expected.pageNumber);
    if (!matched) {
      // Missing expected page in AI response -> treat as page extraction failure, not silent empty
      failedPageCount += 1;
      pageDiagnostics.push({
        pageNumber: expected.pageNumber,
        status: 'EXTRACTION_FAILED',
        charCount: expected.text.length,
        subTopicCount: 0,
        reason: 'MISSING_PAGE_IN_AI_RESPONSE',
      });
      continue;
    }

    const rawSubTopics = matched.subTopics.slice(0, 6);
    if (rawSubTopics.length === 0) {
      // Valid empty subTopics array -> legitimate non-educational page (e.g., cover, TOC, references)
      pageDiagnostics.push({
        pageNumber: expected.pageNumber,
        status: 'NO_EDUCATIONAL_CONTENT',
        charCount: expected.text.length,
        subTopicCount: 0,
        reason: 'NO_TEACHABLE_CONCEPTS_ON_PAGE',
      });
      continue;
    }

    const validUnits: SubTopicUnit[] = [];
    for (const rawSub of rawSubTopics) {
      const normalized = normalizeSubTopicUnit(
        rawSub,
        expected.pageNumber,
        validUnits.length + 1,
        targetLanguages,
      );
      if (normalized) {
        validUnits.push(normalized);
      }
    }

    if (validUnits.length === 0) {
      // Gemini returned subTopics entries, but ALL lacked real title/conceptSummary -> malformed AI output
      failedPageCount += 1;
      pageDiagnostics.push({
        pageNumber: expected.pageNumber,
        status: 'EXTRACTION_FAILED',
        charCount: expected.text.length,
        subTopicCount: 0,
        reason: 'MALFORMED_SUBTOPICS',
      });
      continue;
    }

    const dedupedUnits = deduplicateSubTopicsContextAware(validUnits).map((u, idx) => ({
      ...u,
      orderIndex: idx + 1,
      unitId: `p${expected.pageNumber}_u${idx + 1}`,
    }));

    const mainTopics = cleanKeywordList(matched.mainTopics, 5);
    normalizedPages.push({
      pageNumber: expected.pageNumber,
      mainTopics: mainTopics.length > 0 ? mainTopics : [dedupedUnits[0]!.title],
      subTopics: dedupedUnits,
    });
    pageDiagnostics.push({
      pageNumber: expected.pageNumber,
      status: 'EXTRACTED',
      charCount: expected.text.length,
      subTopicCount: dedupedUnits.length,
    });
  }

  // If every expected page in the batch failed AI extraction (and none were validly empty/extracted), reject batch for retry
  if (normalizedPages.length === 0 && failedPageCount === expectedPages.length) {
    return {
      ok: false,
      summary: '',
      pages: [],
      pageDiagnostics,
      errorCode: 'MALFORMED_SUBTOPICS',
      errorDetail: 'all_batch_pages_failed_validation',
    };
  }

  return {
    ok: true,
    summary: normalizeTextNFC(payload.summary ?? '').trim(),
    difficulty: payload.difficulty,
    pages: normalizedPages,
    pageDiagnostics,
  };
}

// ============================================================================
// Stage 3 — Deterministic Cache Keys & Normalized Concept Identity (Wave 2)
// ============================================================================

export const DISCOVERY_CACHE_VERSION = 'v2';

/**
 * Produces a deterministic, normalized concept identity string from a sub-topic's title
 * and core primary/English keywords so identical concepts reuse cached results cleanly.
 */
export function computeNormalizedConceptKey(
  subTopic: Pick<SubTopicUnit, 'title' | 'keywordsPrimary' | 'keywordsEnglish'>,
): string {
  const titleKey = normalizeComparisonKey(subTopic.title);
  const kwKeys = Array.from(
    new Set(
      [...subTopic.keywordsEnglish, ...subTopic.keywordsPrimary]
        .map((k) => normalizeComparisonKey(k))
        .filter((k) => k.length >= 2 && k !== titleKey),
    ),
  )
    .sort()
    .slice(0, 6);

  return [titleKey, ...kwKeys].filter(Boolean).join('|');
}

/**
 * Builds a complete, versioned cache key for sub-topic discovery accounting for
 * normalized concept identity, language, max duration, search strategy, and ranking version.
 */
export function buildSubTopicCacheKey(params: {
  conceptKey: string;
  language: TargetLanguage;
  maxDurationSeconds: number;
  shortDurationOnly?: boolean;
  strategyVersion?: string;
}): string {
  const safeConcept = normalizeComparisonKey(params.conceptKey).replace(/\s+/g, '_').slice(0, 96) || 'unknown';
  const safeDuration = Math.max(15, Math.min(300, Math.floor(params.maxDurationSeconds)));
  const durMode = (params.shortDurationOnly ?? safeDuration <= 240) ? 'short' : 'any';
  const version = (params.strategyVersion ?? DISCOVERY_CACHE_VERSION).trim() || DISCOVERY_CACHE_VERSION;
  return `seq:${version}:${params.language}:${durMode}:max${safeDuration}:${safeConcept}`;
}

/**
 * Builds a complete, versioned cache key for an individual YouTube search query.
 */
export function buildQueryCacheKey(params: {
  query: string;
  language: TargetLanguage;
  shortDurationOnly?: boolean;
  maxDurationSeconds?: number;
  pageToken?: string;
  strategyVersion?: string;
}): string {
  const cleanQuery = normalizeTextNFC(params.query).toLowerCase().replace(/\s+/g, ' ').trim();
  const durTag = params.shortDurationOnly ? 'short' : 'any';
  const capTag =
    typeof params.maxDurationSeconds === 'number' && Number.isFinite(params.maxDurationSeconds)
      ? `max${Math.floor(params.maxDurationSeconds)}`
      : 'maxdef';
  const version = (params.strategyVersion ?? DISCOVERY_CACHE_VERSION).trim() || DISCOVERY_CACHE_VERSION;
  const pageTag = params.pageToken?.trim() ? `:p:${params.pageToken.trim()}` : '';
  return `yt:${version}:${params.language}:${durTag}:${capTag}:${cleanQuery}${pageTag}`;
}

/**
 * Computes the exact discovery cache keys affected by a single sub-topic's fallback search
 * or duration expansion so only that concept's cache entries are invalidated without touching others.
 */
export function resolveTargetedFallbackCacheKeys(input: {
  subTopic: SubTopicUnit;
  topicHash?: string;
  languages: TargetLanguage[];
  maxDurationSeconds: number;
  strategyVersion?: string;
}): string[] {
  const safeDuration = Math.max(30, Math.min(300, Math.floor(input.maxDurationSeconds)));
  const shortDurationOnly = safeDuration <= 240;
  const normalizedConcept = computeNormalizedConceptKey(input.subTopic);
  const conceptIdentity = input.topicHash?.trim()
    ? `${normalizedConcept}_${input.topicHash.trim()}`
    : normalizedConcept;

  const keys = new Set<string>();
  for (const lang of input.languages) {
    keys.add(
      buildSubTopicCacheKey({
        conceptKey: conceptIdentity,
        language: lang,
        maxDurationSeconds: safeDuration,
        shortDurationOnly,
        strategyVersion: input.strategyVersion,
      }),
    );
    for (const q of buildTargetedSubTopicQueries(input.subTopic, lang)) {
      keys.add(
        buildQueryCacheKey({
          query: q,
          language: lang,
          shortDurationOnly,
          maxDurationSeconds: safeDuration,
          strategyVersion: input.strategyVersion,
        }),
      );
    }
  }
  return Array.from(keys);
}

// ============================================================================
// Stage 3 & 4 — Mandatory Hard Gates (ID/URL, Metadata, Availability, Duration, Language, Dedup)
// ============================================================================

export type HardGateRejectionReason =
  | 'INVALID_VIDEO_ID'
  | 'INVALID_URL'
  | 'INVALID_METADATA'
  | 'NOT_EMBEDDABLE'
  | 'UNAVAILABLE_OR_PRIVATE'
  | 'DURATION_INVALID_OR_EXCEEDED'
  | 'LANGUAGE_MISMATCH'
  | 'DUPLICATE_VIDEO'
  | 'OFF_TOPIC_OR_CLICKBAIT'
  | 'GENERIC_MATCH_ONLY';

export interface HardGateResult {
  passed: boolean;
  reason?: HardGateRejectionReason;
}

interface OffTopicRule {
  category: string;
  blockPattern: RegExp;
  conceptExemptPattern: RegExp;
}

const OFF_TOPIC_BLOCKLIST_RULES: readonly OffTopicRule[] = [
  {
    category: 'KIDS_ENTERTAINMENT',
    blockPattern:
      /\b(kids?\s+(?:song|songs|cartoon|cartoons|video|videos|show|tv|learning\s+colors|abc|nursery|story)|cocomelon|peppa\s+pig|paw\s+patrol|baby\s+shark|nursery\s+rhyme|cartoon\s+for\s+kids|toys?\s+(?:review|unboxing)|play\s+dough|minecraft\s+for\s+kids|roblox\s+story|kids\s+football|kids\s+soccer)\b|أغاني\s+أطفال|كرتون\s+للأطفال|أناشيد\s+أطفال|ألعاب\s+أطفال|أطفال\s+يلعبون/i,
    conceptExemptPattern: /\b(child\s+development|early\s+childhood|pedagogy|pediatric|nursery)\b|تربية\s+الطفل|نمو\s+الطفل/i,
  },
  {
    category: 'FOOTBALL_SPORTS',
    blockPattern:
      /\b(football|soccer|fifa\s*\d*|uefa|champions\s+league|premier\s+league|world\s+cup|messi|ronaldo|mbappe|neymar|nba|nfl|match\s+highlights|goal\s+highlights|penalty\s+shootout|free\s+kick|dribbling\s+skills|fc\s*2[456]|efootball|esports\s+highlights)\b|كرة\s+القدم|مباراة\s+كرة|أهداف\s+المباراة|ملخص\s+مباراة|ميسي|رونالدو|الدوري\s+الإنجليزي|دوري\s+أبطال|فيفا/i,
    conceptExemptPattern: /\b(football|soccer|sports?\s+analytics|athletics|biomechanics)\b|كرة\s+القدم|الرياضة/i,
  },
  {
    category: 'MILITARY_PROMO',
    blockPattern:
      /\b(military\s+(?:promo|parade|edit|training|power|strength|force|weapon|weapons|drone\s+strike|combat|might)|army\s+(?:promo|parade|edit|recruitment|special\s+forces|strong)|special\s+forces|fighter\s+jet|warship|tank\s+battle|missile\s+launch|combat\s+footage|air\s+force\s+promo|defense\s+expo\s+promo|us\s+army\s+promo|russian\s+army)\b|استعراض\s+عسكري|عرض\s+عسكري|القوات\s+الخاصة|ترويج\s+عسكري|أسلحة\s+عسكرية|طائرات\s+حربية|معركة\s+عسكرية|قوة\s+الجيش/i,
    conceptExemptPattern: /\b(military\s+history|geopolitics|defense\s+policy|warfare\s+history|world\s+war)\b|التاريخ\s+العسكري|الحرب\s+العالمية/i,
  },
  {
    category: 'UNRELATED_CONFERENCE_PLENARY',
    blockPattern:
      /\b(opening\s+ceremony|closing\s+ceremony|plenary\s+session|annual\s+conference\s+opening|welcome\s+remarks|fireside\s+chat|panel\s+discussion\s+full|press\s+conference|award\s+ceremony|red\s+carpet|gala\s+dinner|summit\s+plenary|ministerial\s+panel|keynote\s+opening\s+remarks)\b|الجلسة\s+الافتتاحية|حفل\s+الافتتاح|الكلمة\s+الافتتاحية|جلسة\s+حوارية\s+كاملة|مؤتمر\s+صحفي|حفل\s+توزيع\s+جوائز|جلسة\s+عامة\s+للمؤتمر/i,
    conceptExemptPattern: /\b(ceremony|diplomacy|summit|conference\s+management)\b|مراسم|مؤتمر/i,
  },
  {
    category: 'CLICKBAIT_ENTERTAINMENT',
    blockPattern:
      /\b(prank|pranks|funny\s+moments|try\s+not\s+to\s+laugh|meme\s+compilation|reaction\s+video|daily\s+vlog|unboxing\s+haul|official\s+music\s+video|official\s+lyric\s+video|official\s+trailer|gameplay\s+walkthrough|let'?s\s+play|asmr\s+eating|mukbang|tik\s*tok\s+compilation)\b|مقلب|مقالب|تحدي\s+مضحك|فيديو\s+كليب|أغنية\s+رسمية|جيم\s+بلاي|فلوغ\s+يومي/i,
    conceptExemptPattern: /\b(film\s+studies|music\s+theory|media\s+studies)\b|نظرية\s+الموسيقى/i,
  },
];

/**
 * Rejects clearly off-topic, clickbait, entertainment, sports, military promo, and unrelated conference plenary videos
 * unless the target study concept itself explicitly concerns that domain.
 */
export function evaluateOffTopicContent(
  video: Pick<CanonicalVideo, 'title' | 'description' | 'channelTitle'>,
  conceptContext?: string,
): { blocked: boolean; category?: string } {
  const haystack = normalizeTextNFC(
    `${video.title ?? ''} ${video.channelTitle ?? ''} ${(video.description ?? '').slice(0, 360)}`,
  );
  const safeConcept = normalizeTextNFC(conceptContext ?? '');
  for (const rule of OFF_TOPIC_BLOCKLIST_RULES) {
    if (rule.blockPattern.test(haystack)) {
      if (safeConcept && rule.conceptExemptPattern.test(safeConcept)) {
        continue;
      }
      return { blocked: true, category: rule.category };
    }
  }
  return { blocked: false };
}

const GENERIC_BROAD_TOKENS: ReadonlySet<string> = new Set([
  'ai',
  'artificial',
  'intelligence',
  'learning',
  'learn',
  'machine',
  'data',
  'system',
  'systems',
  'tech',
  'technology',
  'computer',
  'science',
  'model',
  'models',
  'algorithm',
  'algorithms',
  'smart',
  'digital',
  'future',
  'modern',
  'basic',
  'basics',
  'intro',
  'introduction',
  'overview',
  'guide',
  'concept',
  'concepts',
  'topic',
  'types',
  'type',
  'method',
  'methods',
  'process',
  'analysis',
  'design',
  'network',
  'networks',
  'functional',
  'limitations',
  'limitation',
  'comparison',
  'characteristics',
  'explained',
  'tutorial',
  'lesson',
  'course',
  'video',
  'shorts',
  'الذكاء',
  'الاصطناعي',
  'ذكاء',
  'اصطناعي',
  'تعلم',
  'التعلم',
  'الاله',
  'اله',
  'علم',
  'علوم',
  'نظام',
  'انظمه',
  'النظام',
  'الانظمه',
  'تكنولوجيا',
  'تقنيه',
  'التقنيه',
  'حاسوب',
  'الحاسوب',
  'كمبيوتر',
  'بيانات',
  'البيانات',
  'نموذج',
  'نماذج',
  'مفهوم',
  'مفاهيم',
  'مقدمه',
  'انواع',
  'اساسيات',
  'طرق',
  'طريقه',
  'عمليه',
  'شرح',
  'مقارنه',
  'الفرق',
]);

const BILINGUAL_SPECIFIC_SYNONYMS: ReadonlyArray<readonly string[]> = [
  ['supervised', 'خاضع', 'اشراف', 'الاشراف', 'موجه', 'الموجه', 'مراقب'],
  ['unsupervised', 'غير خاضع', 'بدون اشراف', 'غير موجه', 'غير مراقب'],
  ['reinforcement', 'معزز', 'المعزز', 'تعزيز', 'التعزيز'],
  ['vision', 'رؤيه', 'الرؤيه', 'بصريه', 'البصريه', 'حاسوبيه', 'الحاسوبيه'],
  ['robotics', 'robot', 'robots', 'روبوت', 'روبوتات', 'الروبوت', 'الروبوتات'],
  ['expert', 'خبير', 'خبيره', 'الخبيره', 'خبراء'],
  ['narrow', 'ani', 'weak', 'ضيق', 'الضيق', 'محدود', 'المحدود'],
  ['general', 'agi', 'strong', 'عام', 'العام', 'شامل', 'الشامل'],
  ['super', 'superintelligence', 'asi', 'فائق', 'الفائق'],
  ['neural', 'عصبي', 'عصبيه', 'العصبيه', 'عصبون'],
  ['deep', 'عميق', 'العميق'],
  ['nlp', 'natural', 'language', 'لغات', 'اللغات', 'لغويه', 'اللغويه'],
  ['classification', 'تصنيف', 'التصنيف'],
  ['regression', 'انحدار', 'الانحدار'],
  ['clustering', 'تجميع', 'التجميع', 'عنقدة', 'عنقده'],
  ['routing', 'توجيه', 'التوجيه'],
  ['binary', 'ثنائي', 'الثنائي'],
  ['framing', 'تاطير', 'التاطير', 'اطار', 'الاطار'],
  ['normalization', 'تطبيع', 'التطبيع'],
];

function expandSpecificTokensBilingually(tokens: string[]): string[] {
  const expanded = new Set<string>(tokens);
  for (const tok of tokens) {
    for (const group of BILINGUAL_SPECIFIC_SYNONYMS) {
      if (group.includes(tok)) {
        for (const syn of group) {
          for (const part of syn.split(/\s+/)) {
            if (part.length >= 2) expanded.add(part);
          }
        }
      }
    }
  }
  return Array.from(expanded);
}

/**
 * Checks whether a candidate video matches at least one SPECIFIC concept token (not merely
 * generic umbrella words like "AI" or "Learning"). Supports EN <-> AR bilingual equivalents.
 */
export function hasSpecificConceptMatch(
  videoText: string,
  conceptTexts: string[],
): { hasSpecificTokens: boolean; matchedSpecific: boolean; matchedTokens: string[] } {
  const rawConceptTokens = Array.from(
    new Set(conceptTexts.flatMap((t) => tokenizeConceptual(t))),
  );
  const specificBase = rawConceptTokens.filter(
    (tok) => tok.length >= 2 && !GENERIC_BROAD_TOKENS.has(tok),
  );
  if (specificBase.length === 0) {
    // Concept itself is purely broad (e.g., "Machine Learning" / "Artificial Intelligence") -> check exact multi-word phrase
    const normalizedVideo = normalizeArabicLight(normalizeTextNFC(videoText).toLowerCase());
    const phrases = conceptTexts
      .map((t) => normalizeArabicLight(sanitizeConceptTitle(t).toLowerCase()))
      .filter((t) => t.length >= 4);
    const phraseHit = phrases.some((p) => normalizedVideo.includes(p));
    return {
      hasSpecificTokens: false,
      matchedSpecific: phraseHit || rawConceptTokens.filter((t) => new Set(tokenizeConceptual(videoText)).has(t)).length >= 2,
      matchedTokens: phraseHit ? phrases.slice(0, 1) : [],
    };
  }

  const expandedTargets = expandSpecificTokensBilingually(specificBase);
  const videoTokens = new Set(tokenizeConceptual(videoText));
  const videoNorm = normalizeArabicLight(normalizeTextNFC(videoText).toLowerCase());
  const matched: string[] = [];

  for (const tok of expandedTargets) {
    if (videoTokens.has(tok)) {
      matched.push(tok);
    } else if (tok.length >= 4 && videoNorm.includes(tok)) {
      matched.push(tok);
    }
  }

  return {
    hasSpecificTokens: true,
    matchedSpecific: matched.length > 0,
    matchedTokens: matched,
  };
}

const EDUCATIONAL_INTENT_PATTERN =
  /\b(explain|explained|explaining|explanation|what\s+is|what\s+are|how\s+does|how\s+to|how\s+it\s+works|tutorial|lesson|lecture|course|crash\s+course|fundamentals|definition|difference\s+between|comparison|vs\.?|versus|guide|walkthrough|in\s+\d+\s+(?:seconds?|minutes?|mins?)|simply|simplified|for\s+beginners|intuition|overview|mechanics|architecture|algorithm|mechanism|working|works|example|examples|animation|visual|visualization|diagram|proof|equation|formula|complexity|step\s+by\s+step|concepts?|introduction|intro|basics|types\s+of|study|learn|academy|university|professor|mit|stanford|khan)\b|شرح|يشرح|نشرح|ما\s+هو|ما\s+هي|كيف\s+يعمل|كيف\s+تعمل|الفرق\s+بين|مقارنة|مقارنه|مفهوم|تعريف|درس|دروس|محاضرة|محاضره|دورة|دوره|تبسيط|ببساطة|ببساطه|باختصار|في\s+دقيقة|في\s+دقيقه|للمبتدئين|تعليم|تعليمي|ملخص|أمثلة|امثله|أنواع|انواع|أساسيات|اساسيات|أكاديمية|اكاديميه|جامعة|جامعه|объяснение|урок|что\s+такое|разбор|простыми\s+словами/i;

/**
 * Verifies clear educational / instructional intent via title/description cues, academic channels,
 * or educational media providers before a video can score above 70%.
 */
export function hasEducationalIntent(
  video: Pick<CanonicalVideo, 'title' | 'description' | 'channelTitle' | 'provider'>,
): boolean {
  const title = String(video.title ?? '');
  const desc = String(video.description ?? '').slice(0, 500);
  const channel = String(video.channelTitle ?? '');
  const channelNorm = normalizeArabicLight(normalizeTextNFC(channel).toLowerCase()).trim();

  if (
    channelNorm.length >= 2 &&
    (WHITELISTED_EDUCATIONAL_CHANNELS.has(channelNorm) ||
      Array.from(WHITELISTED_EDUCATIONAL_CHANNELS).some(
        (w) => channelNorm.includes(w) || w.includes(channelNorm),
      ))
  ) {
    return true;
  }

  if (EDUCATIONAL_INTENT_PATTERN.test(`${title} ${desc} ${channel}`)) {
    return true;
  }

  if (video.provider === 'WIKIMEDIA' && desc.trim().length >= 15) {
    return true;
  }

  return false;
}

const UNAVAILABLE_TITLE_PATTERN =
  /^(\[?(private|deleted|unavailable)\s+video\]?|video unavailable|فيديو خاص|فيديو محذوف)$/i;

const INVALID_UPLOAD_STATUSES = new Set(['deleted', 'rejected', 'failed']);

export function passesDurationGate(
  durationSeconds: number,
  maxDurationSeconds: number = DEFAULT_MAX_DURATION_SECONDS,
): boolean {
  if (
    !Number.isFinite(durationSeconds) ||
    durationSeconds <= 0 ||
    !Number.isFinite(maxDurationSeconds) ||
    maxDurationSeconds <= 0
  ) {
    return false;
  }
  return durationSeconds <= maxDurationSeconds;
}

/**
 * Verifies video language via explicit audio metadata + title/description script ratios.
 * Rejects mismatches immediately so Arabic feeds don't leak English clips (or vice versa).
 */
export function passesLanguageGate(
  video: Pick<CanonicalVideo, 'title' | 'description' | 'language'>,
  requestedLanguage: TargetLanguage,
  defaultAudioLanguage?: string | null,
): boolean {
  const audio = (defaultAudioLanguage ?? '').trim().toLowerCase();
  const safeTitle = typeof video.title === 'string' ? video.title : '';
  const safeDesc = typeof video.description === 'string' ? video.description : '';
  const titleCheck = detectTextLanguage(safeTitle);
  const fullCheck = detectTextLanguage(`${safeTitle} ${safeDesc.slice(0, 260)}`);

  if (requestedLanguage === 'ar') {
    if (audio && !audio.startsWith('ar')) {
      return false;
    }
    const hasArabicScript = titleCheck.arabicRatio >= 0.25 || fullCheck.arabicRatio >= 0.22;
    if (audio.startsWith('ar')) {
      return true;
    }
    return hasArabicScript;
  }

  if (requestedLanguage === 'ru') {
    if (audio && !audio.startsWith('ru')) {
      return false;
    }
    const hasCyrillicScript = titleCheck.cyrillicRatio >= 0.25 || fullCheck.cyrillicRatio >= 0.22;
    if (audio.startsWith('ru')) {
      return true;
    }
    return hasCyrillicScript;
  }

  // requestedLanguage === 'en'
  if (audio && !audio.startsWith('en')) {
    return false;
  }
  if (audio.startsWith('en')) {
    return titleCheck.arabicRatio < 0.45 && titleCheck.cyrillicRatio < 0.45;
  }
  return (
    titleCheck.latinRatio >= 0.55 &&
    fullCheck.arabicRatio < 0.35 &&
    fullCheck.cyrillicRatio < 0.35
  );
}

function isValidYouTubeUrlForId(url: string | undefined, expectedVideoId: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.hostname === 'www.youtube.com' || parsed.hostname === 'youtube.com') {
      if (parsed.pathname === '/watch') {
        return parsed.searchParams.get('v') === expectedVideoId;
      }
      if (parsed.pathname.startsWith('/shorts/')) {
        return parsed.pathname.slice('/shorts/'.length).split('/')[0] === expectedVideoId;
      }
      return false;
    }
    if (parsed.hostname === 'youtu.be') {
      return parsed.pathname.slice(1).split('/')[0] === expectedVideoId;
    }
    return false;
  } catch {
    return false;
  }
}

function isValidFallbackProviderVideo(video: CanonicalVideo): { ok: boolean; reason?: HardGateResult['reason'] } {
  if (!video.externalVideoId || video.externalVideoId.trim().length < 2 || video.externalVideoId.length > 160) {
    return { ok: false, reason: 'INVALID_VIDEO_ID' };
  }
  try {
    const ext = new URL(video.externalUrl);
    if (ext.protocol !== 'https:') {
      return { ok: false, reason: 'INVALID_URL' };
    }
  } catch {
    return { ok: false, reason: 'INVALID_URL' };
  }

  if (video.provider === 'WIKIMEDIA') {
    if (!video.directVideoUrl) return { ok: false, reason: 'INVALID_URL' };
    try {
      const direct = new URL(video.directVideoUrl);
      if (direct.protocol !== 'https:') return { ok: false, reason: 'INVALID_URL' };
    } catch {
      return { ok: false, reason: 'INVALID_URL' };
    }
    return { ok: true };
  }

  if (video.provider === 'DAILYMOTION' || video.provider === 'PEERTUBE') {
    if (!video.embedUrl) return { ok: false, reason: 'INVALID_URL' };
    try {
      const embed = new URL(video.embedUrl);
      if (embed.protocol !== 'https:') return { ok: false, reason: 'INVALID_URL' };
    } catch {
      return { ok: false, reason: 'INVALID_URL' };
    }
    return { ok: true };
  }

  return { ok: false, reason: 'INVALID_VIDEO_ID' };
}

export function evaluateHardGates(
  candidate: VideoCandidateForScoring,
  requestedLanguage: TargetLanguage,
  maxDurationSeconds: number = DEFAULT_MAX_DURATION_SECONDS,
  options?: {
    seenVideoIds?: ReadonlySet<string>;
    subTopic?: Pick<SubTopicUnit, 'title' | 'keywordsPrimary' | 'keywordsEnglish' | 'conceptSummary'>;
    allowEnglishFallback?: boolean;
  },
): HardGateResult {
  if (!candidate || !candidate.video) {
    return { passed: false, reason: 'INVALID_METADATA' };
  }
  const { video } = candidate;

  // Gate 1: Verified video ID & valid matching HTTPS URL (provider-aware)
  if (!video.provider || video.provider === 'YOUTUBE') {
    if (!video.externalVideoId || !YOUTUBE_ID_REGEX.test(video.externalVideoId)) {
      return { passed: false, reason: 'INVALID_VIDEO_ID' };
    }
    if (!isValidYouTubeUrlForId(video.externalUrl, video.externalVideoId)) {
      return { passed: false, reason: 'INVALID_URL' };
    }
  } else {
    const fallbackCheck = isValidFallbackProviderVideo(video);
    if (!fallbackCheck.ok) {
      return { passed: false, reason: fallbackCheck.reason ?? 'INVALID_URL' };
    }
  }

  // Gate 2: Valid video metadata (non-empty title & channel)
  const cleanTitle = normalizeTextNFC(String(video.title ?? '')).trim();
  const cleanChannel = normalizeTextNFC(String(video.channelTitle ?? '')).trim();
  if (cleanTitle.length < 3 || cleanChannel.length < 1) {
    return { passed: false, reason: 'INVALID_METADATA' };
  }

  // Gate 3: Not unavailable, private, deleted, non-embeddable, or active livestream
  if (candidate.isUnavailable || UNAVAILABLE_TITLE_PATTERN.test(cleanTitle)) {
    return { passed: false, reason: 'UNAVAILABLE_OR_PRIVATE' };
  }
  if (candidate.privacyStatus && candidate.privacyStatus.toLowerCase() !== 'public') {
    return { passed: false, reason: 'UNAVAILABLE_OR_PRIVATE' };
  }
  if (candidate.uploadStatus && INVALID_UPLOAD_STATUSES.has(candidate.uploadStatus.toLowerCase())) {
    return { passed: false, reason: 'UNAVAILABLE_OR_PRIVATE' };
  }
  if (candidate.liveBroadcastContent && candidate.liveBroadcastContent.toLowerCase() !== 'none') {
    return { passed: false, reason: 'UNAVAILABLE_OR_PRIVATE' };
  }
  if (!video.embeddable) {
    return { passed: false, reason: 'NOT_EMBEDDABLE' };
  }

  const isFallbackProvider = Boolean(video.provider && video.provider !== 'YOUTUBE');

  // Gate 4: Duration within configured limit (fallback providers allow up to 600s while preferring <= 240s)
  const effectiveMaxDuration = isFallbackProvider
    ? Math.max(maxDurationSeconds, 600)
    : maxDurationSeconds;
  if (!passesDurationGate(video.durationSeconds, effectiveMaxDuration)) {
    return { passed: false, reason: 'DURATION_INVALID_OR_EXCEEDED' };
  }

  // Gate 5: Language compatibility
  // Strict in Stages 1 & 2; allows English YouTube/fallback candidates when explicitly in Stage 3/4 cross-language fallback
  const audioLang = candidate.defaultAudioLanguage ?? video.defaultAudioLanguage ?? null;
  if (!passesLanguageGate(video, requestedLanguage, audioLang)) {
    const canUseEnglishFallback =
      (isFallbackProvider || Boolean(options?.allowEnglishFallback) || Boolean(candidate.isFallbackLanguage)) &&
      requestedLanguage !== 'en' &&
      passesLanguageGate(video, 'en', audioLang);
    if (!canUseEnglishFallback) {
      return { passed: false, reason: 'LANGUAGE_MISMATCH' };
    }
  }

  // Gate 6: Block off-topic, clickbait, kids entertainment, sports/football, military promos & unrelated conference plenaries
  const conceptContextText = options?.subTopic
    ? `${options.subTopic.title} ${options.subTopic.keywordsPrimary.join(' ')} ${options.subTopic.keywordsEnglish.join(' ')}`
    : undefined;
  const offTopic = evaluateOffTopicContent(video, conceptContextText);
  if (offTopic.blocked) {
    return { passed: false, reason: 'OFF_TOPIC_OR_CLICKBAIT' };
  }

  // Gate 7: Reject generic-only word matches (e.g. matching only "AI" or "Learning" without the specific concept)
  if (options?.subTopic) {
    const specificCheck = hasSpecificConceptMatch(
      `${video.title ?? ''} ${(video.description ?? '').slice(0, 450)}`,
      [
        options.subTopic.title,
        ...(options.subTopic.keywordsPrimary ?? []),
        ...(options.subTopic.keywordsEnglish ?? []),
      ],
    );
    if (specificCheck.hasSpecificTokens && !specificCheck.matchedSpecific) {
      return { passed: false, reason: 'GENERIC_MATCH_ONLY' };
    }
  }

  // Gate 8: No duplicate video (supports both raw ID and composite provider:videoId keys)
  const compositeKey = `${video.provider ?? 'YOUTUBE'}:${video.externalVideoId}`;
  if (
    options?.seenVideoIds?.has(compositeKey) ||
    options?.seenVideoIds?.has(video.externalVideoId)
  ) {
    return { passed: false, reason: 'DUPLICATE_VIDEO' };
  }

  // Orientation Policy (DOCUMENT_MODE): Both vertical (isVertical === true) and horizontal
  // (isVertical === false) educational videos are explicitly ALLOWED here so uploaded document
  // concepts maintain strong coverage; vertical Shorts receive a +12 scoring priority boost instead.
  return { passed: true };
}

/**
 * Deterministically deduplicates video candidates by externalVideoId while preserving order.
 */
export function deduplicateVideoCandidates(
  candidates: VideoCandidateForScoring[],
): VideoCandidateForScoring[] {
  const seen = new Set<string>();
  const unique: VideoCandidateForScoring[] = [];
  for (const cand of candidates) {
    const id = cand?.video?.externalVideoId;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    unique.push(cand);
  }
  return unique;
}

// ============================================================================
// Stage 5 — 100-Point Relevance Scoring Rubric (45 / 25 / 15 / 15)
// ============================================================================

const BROAD_OVERVIEW_VIDEO_PATTERN =
  /\b(full course|complete course|entire course|all algorithms|100 concepts|everything you need|roadmap|top \d+|compilation|full playlist|ultimate guide to everything|zero to hero)\b|كورس كامل|دورة كاملة|ملخص شامل للمنهج|جميع الخوارزميات|خارطة طريق/i;

const BROAD_SUBTOPIC_EXEMPT_PATTERN =
  /\b(course|roadmap|overview|survey|summary)\b|كورس|دورة|خارطة|ملخص شامل/i;

const UNKNOWN_CHANNEL_PATTERN = /^(unknown|unknown-channel|n\/a|none|educational channel)$/i;

function computePhraseCoverage(terms: string[], targetNormalized: string): number {
  const cleanTerms = Array.from(
    new Set(
      terms
        .map((t) => normalizeArabicLight(normalizeTextNFC(String(t ?? '')).toLowerCase()).trim())
        .filter((t) => t.length >= 2),
    ),
  );
  if (cleanTerms.length === 0 || !targetNormalized) return 0;

  let matchedWeight = 0;
  for (const term of cleanTerms) {
    if (targetNormalized.includes(term)) {
      matchedWeight += 1;
    } else {
      const words = term.split(/\s+/).filter((w) => w.length >= 2);
      if (words.length > 1) {
        const partialHits = words.filter((w) => targetNormalized.includes(w)).length;
        matchedWeight += (partialHits / words.length) * 0.7;
      }
    }
  }

  const denominator = Math.min(cleanTerms.length, 4);
  return Math.min(100, Math.max(0, (matchedWeight / Math.max(1, denominator)) * 100));
}

function computeSemanticAlignmentScore(
  subTopic: SubTopicUnit,
  candidate: VideoCandidateForScoring,
): number {
  const safeTitle = String(candidate.video?.title ?? '');
  const safeDesc = String(candidate.video?.description ?? '');
  const titleNorm = normalizeArabicLight(normalizeTextNFC(safeTitle).toLowerCase());
  const descNorm = normalizeArabicLight(normalizeTextNFC(safeDesc).toLowerCase());
  const fullNorm = `${titleNorm} ${descNorm}`;

  const titleNormTarget = normalizeArabicLight(normalizeTextNFC(subTopic.title ?? '').toLowerCase()).trim();
  const titleTokens = tokenizeConceptual(subTopic.title ?? '');
  const summaryTokens = tokenizeConceptual(subTopic.conceptSummary ?? '');
  const engTokens = (subTopic.keywordsEnglish ?? []).flatMap((k) => tokenizeConceptual(k));
  const primTokens = (subTopic.keywordsPrimary ?? []).flatMap((k) => tokenizeConceptual(k));
  const coreConceptTokens = Array.from(new Set([...titleTokens, ...summaryTokens, ...engTokens, ...primTokens]));

  const videoTitleTokens = new Set(tokenizeConceptual(safeTitle));
  const videoAllTokens = new Set(tokenizeConceptual(`${safeTitle} ${safeDesc}`));

  // Direct sub-topic title or core English/Primary concept phrase match in video title
  const exactTitleMatch =
    (titleNormTarget.length >= 3 && titleNorm.includes(titleNormTarget)) ||
    (subTopic.keywordsEnglish ?? []).some((k) => {
      const clean = String(k ?? '').toLowerCase().trim();
      return clean.length >= 3 && titleNorm.includes(clean);
    }) ||
    (subTopic.keywordsPrimary ?? []).some((k) => {
      const clean = normalizeArabicLight(String(k ?? '').toLowerCase()).trim();
      return clean.length >= 3 && titleNorm.includes(clean);
    });

  // Title token focus: verifies the video is *about* this concept (not just a passing mention in desc)
  const titleFocusHits = titleTokens.filter((t) => videoTitleTokens.has(t)).length;
  const engTitleHits = engTokens.filter((t) => videoTitleTokens.has(t)).length;
  const primTitleHits = primTokens.filter((t) => videoTitleTokens.has(t)).length;
  const titleFocusRatio = Math.max(
    titleTokens.length > 0 ? titleFocusHits / Math.min(3, titleTokens.length) : 0,
    engTokens.length > 0 ? engTitleHits / Math.min(2, engTokens.length) : 0,
    primTokens.length > 0 ? primTitleHits / Math.min(2, primTokens.length) : 0,
  );

  // Concept summary explanation alignment across title + description
  const summaryHits = summaryTokens.filter((t) => videoAllTokens.has(t)).length;
  const summaryRatio =
    summaryTokens.length > 0 ? Math.min(1, summaryHits / Math.min(5, summaryTokens.length)) : 0;

  // Overall core concept token overlap
  const coreHits = coreConceptTokens.filter((t) => videoAllTokens.has(t)).length;
  const coreRatio =
    coreConceptTokens.length > 0 ? Math.min(1, coreHits / Math.min(6, coreConceptTokens.length)) : 0;

  const titleHasAnyAlignment = exactTitleMatch || titleFocusRatio >= 0.34;
  let heuristicScore =
    (exactTitleMatch ? 42 : 0) +
    Math.min(1, titleFocusRatio) * 30 +
    summaryRatio * 24 +
    coreRatio * 14;

  // Instructional alignment bonus (explains/teaches the concept)
  if (
    /explain|how |what is|tutorial|in \d+ seconds|crash course|lesson|definition|difference between|comparison|شرح|مفهوم|تعريف|الفرق بين|مقارنة|تبسيط|في دقيقة/i.test(
      fullNorm,
    )
  ) {
    heuristicScore += 8;
  }

  // Penalize broad compilation / full-course videos that only mention a specific sub-topic in passing
  if (
    BROAD_OVERVIEW_VIDEO_PATTERN.test(titleNorm) &&
    !BROAD_SUBTOPIC_EXEMPT_PATTERN.test(titleNormTarget)
  ) {
    heuristicScore -= 24;
  }

  if (!titleHasAnyAlignment) {
    // Passing mention in description without title focus -> cap semantic score low
    heuristicScore = Math.min(heuristicScore, 44);
  }

  const clampedHeuristic = Math.min(100, Math.max(0, heuristicScore));
  if (typeof candidate.semanticAlignmentHint === 'number' && Number.isFinite(candidate.semanticAlignmentHint)) {
    // Never blindly trust AI-generated scores: cap AI weight to 35% and bound by lexical title evidence
    const hint = Math.min(100, Math.max(0, candidate.semanticAlignmentHint));
    const blended = 0.35 * hint + 0.65 * clampedHeuristic;
    const evidenceCapped = titleHasAnyAlignment ? blended : Math.min(blended, 52);
    return Math.round(Math.min(100, Math.max(0, evidenceCapped)));
  }

  return Math.round(clampedHeuristic);
}

function computeKeywordCoverageScore(subTopic: SubTopicUnit, video: CanonicalVideo): number {
  const titleNorm = normalizeArabicLight(normalizeTextNFC(String(video?.title ?? '')).toLowerCase());
  const descNorm = normalizeArabicLight(normalizeTextNFC(String(video?.description ?? '')).toLowerCase());

  const combinedTerms = [
    ...(subTopic.keywordsPrimary ?? []),
    ...(subTopic.keywordsEnglish ?? []),
    subTopic.title ?? '',
  ];
  const titleCoverage = computePhraseCoverage(combinedTerms, titleNorm);
  const descCoverage = computePhraseCoverage(combinedTerms, descNorm);

  // Exact 70% Title / 30% Description weighting, normalized 0..100
  return Math.round(Math.min(100, Math.max(0, 0.7 * titleCoverage + 0.3 * descCoverage)));
}

function computeAuthorityClarityScore(candidate: VideoCandidateForScoring): number {
  const video = candidate.video;
  const rawChannel = normalizeTextNFC(String(video?.channelTitle ?? '')).trim();
  const channelNorm = normalizeArabicLight(rawChannel.toLowerCase()).trim();
  const hasKnownChannel = channelNorm.length >= 2 && !UNKNOWN_CHANNEL_PATTERN.test(channelNorm);

  const isWhitelisted =
    hasKnownChannel &&
    (WHITELISTED_EDUCATIONAL_CHANNELS.has(channelNorm) ||
      Array.from(WHITELISTED_EDUCATIONAL_CHANNELS).some(
        (whitelisted) => channelNorm.includes(whitelisted) || whitelisted.includes(channelNorm),
      ));

  const rawLikes = candidate.likeCount ?? video?.likeCount ?? 0;
  const rawViews = video?.viewCount ?? 0;
  const likes = Number.isFinite(rawLikes) && rawLikes > 0 ? rawLikes : 0;
  const views = Number.isFinite(rawViews) && rawViews > 0 ? rawViews : 0;
  const hasStats = views > 0 || likes > 0;

  // Missing metadata must NOT receive unjustified high authority points
  let score = isWhitelisted ? 86 : hasKnownChannel ? (hasStats ? 54 : 42) : 20;

  // Strictly capped popularity / engagement contribution (max +10 pts) so popularity cannot overpower semantics
  if (views >= 500 && likes > 0) {
    const ratio = likes / views;
    if (ratio >= 0.04) score += 10;
    else if (ratio >= 0.025) score += 7;
    else if (ratio >= 0.015) score += 4;
  } else if (views >= 20_000) {
    score += 6;
  } else if (views >= 2_000) {
    score += 3;
  }

  // Educational clarity / academy signal
  const combined = `${String(video?.title ?? '')} ${rawChannel}`.toLowerCase();
  if (/academy|university|science|math|cs50|explained|school|tutor|درس|أكاديمية|جامعة|شرح|تعليم/i.test(combined)) {
    score += 8;
  }

  // Clickbait / entertainment demotion
  if (/prank|funny|meme|reaction|vlog|unboxing|music video|مقلب|تحدي|ضحك|أغنية/i.test(combined)) {
    score -= 45;
  }

  return Math.round(Math.min(100, Math.max(0, score)));
}

function computeShortFormPacingScore(
  durationSeconds: number,
  maxDurationSeconds: number = DEFAULT_MAX_DURATION_SECONDS,
): number {
  if (
    !Number.isFinite(durationSeconds) ||
    !Number.isFinite(maxDurationSeconds) ||
    durationSeconds <= 0 ||
    maxDurationSeconds <= 0 ||
    durationSeconds > maxDurationSeconds
  ) {
    return 0;
  }
  // Full points for focused micro-lectures (45s - maxDurationSeconds)
  if (durationSeconds >= 45 && durationSeconds <= Math.max(180, maxDurationSeconds)) {
    return 100;
  }
  // Moderate score for 20s - 44s quick explainers
  if (durationSeconds >= 20 && durationSeconds < 45) {
    const ratio = (durationSeconds - 20) / 25;
    return Math.round(62 + ratio * 33);
  }
  // Strong penalty for ultra-short superficial clips (< 20s)
  return Math.max(10, Math.round((durationSeconds / 20) * 35));
}

/**
 * Stage 5: Deterministic 100-Point Metadata-Based Relevance Scoring Rubric.
 * Formula: Math.round(0.45 * S_semantic + 0.25 * S_keywords + 0.15 * S_authority + 0.15 * S_pacing)
 * Note: Represents metadata-based topical relevance, NOT independently verified scientific accuracy.
 */
export function calculateRelevanceScore(
  subTopic: SubTopicUnit,
  videoCandidate: VideoCandidateForScoring,
  maxDurationSeconds: number = DEFAULT_MAX_DURATION_SECONDS,
): {
  totalScore: number;
  relevanceScore: number;
  breakdown: RelevanceScoreBreakdown;
} {
  if (!subTopic || !videoCandidate || !videoCandidate.video) {
    return {
      totalScore: 0,
      relevanceScore: 0,
      breakdown: {
        semanticAlignment: 0,
        keywordCoverage: 0,
        authorityClarity: 0,
        shortFormPacing: 0,
      },
    };
  }

  // Hard zero for off-topic / clickbait / kids / football / military / unrelated conference plenaries
  const conceptContext = `${subTopic.title} ${(subTopic.keywordsPrimary ?? []).join(' ')} ${(subTopic.keywordsEnglish ?? []).join(' ')}`;
  if (evaluateOffTopicContent(videoCandidate.video, conceptContext).blocked) {
    return {
      totalScore: 0,
      relevanceScore: 0,
      breakdown: {
        semanticAlignment: 0,
        keywordCoverage: 0,
        authorityClarity: 0,
        shortFormPacing: 0,
      },
    };
  }

  const specificAlignment = hasSpecificConceptMatch(
    `${videoCandidate.video.title ?? ''} ${(videoCandidate.video.description ?? '').slice(0, 500)}`,
    [subTopic.title, ...(subTopic.keywordsPrimary ?? []), ...(subTopic.keywordsEnglish ?? [])],
  );
  const educationalIntentMet = hasEducationalIntent(videoCandidate.video);
  const passesTopicalAndEducationalRequirement =
    specificAlignment.matchedSpecific && educationalIntentMet;

  const isFallbackProvider = Boolean(
    videoCandidate.video.provider && videoCandidate.video.provider !== 'YOUTUBE',
  );

  const semanticAlignment = computeSemanticAlignmentScore(subTopic, videoCandidate);
  const keywordCoverage = computeKeywordCoverageScore(subTopic, videoCandidate.video);

  const isVerticalShort = resolveVideoIsVertical(videoCandidate.video);
  // Apply +12 vertical priority boost only when topical alignment & educational intent are met
  const verticalPriorityBonus =
    isVerticalShort && passesTopicalAndEducationalRequirement ? VERTICAL_SHORTS_PRIORITY_BONUS : 0;

  if (isFallbackProvider) {
    // Fair 70/20/10 fallback rubric (no YouTube 50-channel whitelist penalty) + vertical Shorts priority boost
    const dur = videoCandidate.video.durationSeconds;
    const shortFormPacing =
      dur >= 15 && dur <= 240
        ? 100
        : dur > 240 && dur <= 600
          ? 70
          : dur >= 10 && dur < 15
            ? 45
            : 0;

    const v = videoCandidate.video;
    const combined = `${String(v.title ?? '')} ${String(v.channelTitle ?? '')}`.toLowerCase();
    let playabilityClarity = 0;
    if (
      (v.embedUrl && v.embedUrl.startsWith('https://')) ||
      (v.directVideoUrl && v.directVideoUrl.startsWith('https://'))
    ) {
      playabilityClarity += 45;
    }
    if (String(v.title ?? '').trim().length >= 8 && String(v.description ?? '').trim().length >= 10) {
      playabilityClarity += 30;
    } else if (String(v.title ?? '').trim().length >= 8) {
      playabilityClarity += 20;
    }
    if (String(v.channelTitle ?? '').trim().length >= 2) {
      playabilityClarity += 15;
    }
    if ((v.viewCount ?? 0) >= 100 || /academy|university|science|math|explained|tutorial|lesson|course|شرح|درس/i.test(combined)) {
      playabilityClarity += 10;
    }
    if (/prank|funny|meme|reaction|vlog|unboxing|music video|مقلب|تحدي|ضحك|أغنية/i.test(combined)) {
      playabilityClarity -= 45;
    }
    const authorityClarity = Math.round(Math.min(100, Math.max(0, playabilityClarity)));
    const topicScore = Math.round(0.65 * semanticAlignment + 0.35 * keywordCoverage);

    let totalScore = Math.min(
      100,
      Math.max(
        0,
        Math.round(0.7 * topicScore + 0.2 * shortFormPacing + 0.1 * authorityClarity) +
          verticalPriorityBonus,
      ),
    );
    // Require BOTH specific topical alignment AND educational intent before awarding > 70%
    if (!passesTopicalAndEducationalRequirement) {
      totalScore = Math.min(totalScore, 68);
    }

    return {
      totalScore,
      relevanceScore: totalScore,
      breakdown: {
        semanticAlignment,
        keywordCoverage,
        authorityClarity,
        shortFormPacing,
      },
    };
  }

  const authorityClarity = computeAuthorityClarityScore(videoCandidate);
  const shortFormPacing = computeShortFormPacingScore(
    videoCandidate.video.durationSeconds,
    maxDurationSeconds,
  );

  let totalScore = Math.min(
    100,
    Math.max(
      0,
      Math.round(
        0.45 * semanticAlignment +
          0.25 * keywordCoverage +
          0.15 * authorityClarity +
          0.15 * shortFormPacing,
      ) + verticalPriorityBonus,
    ),
  );
  // Require BOTH specific topical alignment AND educational intent before awarding > 70%
  if (!passesTopicalAndEducationalRequirement) {
    totalScore = Math.min(totalScore, 68);
  }

  return {
    totalScore,
    relevanceScore: totalScore,
    breakdown: {
      semanticAlignment,
      keywordCoverage,
      authorityClarity,
      shortFormPacing,
    },
  };
}

/**
 * Deterministic comparator for two ScoredVideo candidates.
 * Prioritizes native target-language videos ahead of cross-language fallbacks,
 * then higher score, then vertical Shorts on exact score ties.
 */
export function compareScoredVideosDeterministic(a: ScoredVideo, b: ScoredVideo): number {
  const aFallback = a.isFallbackLanguage ? 1 : 0;
  const bFallback = b.isFallbackLanguage ? 1 : 0;
  if (aFallback !== bFallback) return aFallback - bFallback;
  const scoreA = a.relevanceScore ?? a.accuracyScore;
  const scoreB = b.relevanceScore ?? b.accuracyScore;
  if (scoreB !== scoreA) return scoreB - scoreA;
  const aVert = resolveVideoIsVertical(a.video) ? 1 : 0;
  const bVert = resolveVideoIsVertical(b.video) ? 1 : 0;
  if (bVert !== aVert) return bVert - aVert;
  if (b.breakdown.semanticAlignment !== a.breakdown.semanticAlignment) {
    return b.breakdown.semanticAlignment - a.breakdown.semanticAlignment;
  }
  if (b.breakdown.keywordCoverage !== a.breakdown.keywordCoverage) {
    return b.breakdown.keywordCoverage - a.breakdown.keywordCoverage;
  }
  if (b.breakdown.authorityClarity !== a.breakdown.authorityClarity) {
    return b.breakdown.authorityClarity - a.breakdown.authorityClarity;
  }
  if (b.video.durationSeconds !== a.video.durationSeconds) {
    return b.video.durationSeconds - a.video.durationSeconds;
  }
  return a.video.externalVideoId.localeCompare(b.video.externalVideoId);
}

/**
 * Stage 4 + 5: Validates candidates against all Mandatory Hard Gates, removes duplicates,
 * computes 100-point Relevance Scores, filters by threshold, and ranks deterministically.
 */
export function rankSubTopicCandidates(input: {
  subTopic: SubTopicUnit;
  candidates: VideoCandidateForScoring[];
  language: TargetLanguage;
  maxDurationSeconds: number;
  minRelevanceThreshold?: number;
  excludedVideoIds?: ReadonlySet<string>;
  allowEnglishFallback?: boolean;
}): ScoredVideo[] {
  const seen = new Set<string>(input.excludedVideoIds ?? []);
  const threshold = input.minRelevanceThreshold ?? 0;
  const scored: ScoredVideo[] = [];

  for (const candidate of input.candidates) {
    const allowEnFallback =
      Boolean(input.allowEnglishFallback) || Boolean(candidate.isFallbackLanguage);
    const gate = evaluateHardGates(candidate, input.language, input.maxDurationSeconds, {
      seenVideoIds: seen,
      subTopic: input.subTopic,
      allowEnglishFallback: allowEnFallback,
    });
    if (!gate.passed) continue;

    seen.add(candidate.video.externalVideoId);
    const { relevanceScore, breakdown } = calculateRelevanceScore(
      input.subTopic,
      candidate,
      input.maxDurationSeconds,
    );
    if (relevanceScore < threshold) continue;

    const audioLang = candidate.defaultAudioLanguage ?? candidate.video.defaultAudioLanguage ?? null;
    const isCrossLangFallback =
      Boolean(candidate.isFallbackLanguage) ||
      (input.language !== 'en' && !passesLanguageGate(candidate.video, input.language, audioLang));

    scored.push({
      video: candidate.video,
      language: isCrossLangFallback ? 'en' : input.language,
      relevanceScore,
      accuracyScore: relevanceScore,
      breakdown,
      ...(isCrossLangFallback
        ? {
            isFallbackLanguage: true,
            fallbackNote:
              candidate.fallbackNote ??
              (input.language === 'ar'
                ? 'بديل تعليمي بالإنجليزية لعدم توفر شرح عربي مطابق'
                : 'English educational fallback'),
          }
        : {}),
    });
  }

  scored.sort(compareScoredVideosDeterministic);
  return scored;
}

// ============================================================================
// Stage 6 — Sequential Feed Assembly & Smart Concept Fallback Cards
// ============================================================================

function classifyFallbackResolution(
  statusesByLang: Record<string, UnitRetrievalStatus>,
  isPending: boolean,
): {
  resolutionState: Exclude<SubTopicResolutionState, 'VideoAvailable'>;
  failureCategory: SubTopicSearchFailureCategory;
  reason: string;
} {
  if (isPending || Object.values(statusesByLang).includes('SEARCHING')) {
    return {
      resolutionState: 'Searching',
      failureCategory: 'NO_SUITABLE_VIDEO',
      reason: 'SEARCHING',
    };
  }

  const statuses = Object.values(statusesByLang);
  if (statuses.includes('QUOTA_EXHAUSTED')) {
    return {
      resolutionState: 'SearchFailed',
      failureCategory: 'QUOTA_EXHAUSTED',
      reason: 'QUOTA_EXHAUSTED',
    };
  }
  if (statuses.includes('NETWORK_ERROR')) {
    return {
      resolutionState: 'SearchFailed',
      failureCategory: 'NETWORK_ERROR',
      reason: 'NETWORK_ERROR',
    };
  }
  if (statuses.includes('API_ERROR')) {
    return {
      resolutionState: 'SearchFailed',
      failureCategory: 'API_ERROR',
      reason: 'API_ERROR',
    };
  }
  if (statuses.includes('BUDGET_EXHAUSTED')) {
    return {
      resolutionState: 'ConceptFallback',
      failureCategory: 'BUDGET_EXHAUSTED',
      reason: 'BUDGET_EXHAUSTED',
    };
  }
  if (statuses.includes('PROVIDER_UNCONFIGURED')) {
    return {
      resolutionState: 'ConceptFallback',
      failureCategory: 'PROVIDER_UNCONFIGURED',
      reason: 'PROVIDER_UNCONFIGURED',
    };
  }
  if (statuses.length > 0 && statuses.every((s) => s === 'UNSUPPORTED_LANGUAGE')) {
    return {
      resolutionState: 'ConceptFallback',
      failureCategory: 'UNSUPPORTED_LANGUAGE',
      reason: 'UNSUPPORTED_LANGUAGE',
    };
  }
  return {
    resolutionState: 'NoSuitableVideo',
    failureCategory: 'NO_SUITABLE_VIDEO',
    reason: 'NO_CANDIDATE_MET_RELEVANCE_THRESHOLD',
  };
}

export function evaluateSubTopicCandidates(input: {
  subTopic: SubTopicUnit;
  candidatesByLanguage: Record<string, VideoCandidateForScoring[]>;
  config: SequentialCurationConfig;
  existingMatchedByLang?: Record<string, ScoredVideo>;
  excludedVideoIdsByLang?: Record<string, ReadonlySet<string>>;
  retrievalStatusByLang?: Record<string, UnitRetrievalStatus>;
  isPending?: boolean;
}): SequentialFeedItem {
  const { subTopic, candidatesByLanguage, config } = input;
  const matchedVideosByLang: Record<string, ScoredVideo> = {};

  // Normalize any existing matches to carry both relevanceScore and backward-compatible accuracyScore
  for (const [lang, existing] of Object.entries(input.existingMatchedByLang ?? {})) {
    const score = existing.relevanceScore ?? existing.accuracyScore;
    matchedVideosByLang[lang] = {
      ...existing,
      relevanceScore: score,
      accuracyScore: score,
    };
  }

  // Track video IDs already assigned to earlier language tabs of this same sub-topic
  // so multilingual tabs show distinct videos whenever alternatives meet threshold.
  const sameUnitChosenVideoIds = new Set<string>(
    Object.values(matchedVideosByLang).map((m) => m.video.externalVideoId),
  );

  for (const lang of config.targetLanguages) {
    const rawList = candidatesByLanguage[lang] ?? [];
    const baseExcluded = input.excludedVideoIdsByLang?.[lang];
    const combinedExcluded = new Set<string>(baseExcluded ?? []);
    for (const id of sameUnitChosenVideoIds) combinedExcluded.add(id);

    let ranked = rankSubTopicCandidates({
      subTopic,
      candidates: rawList,
      language: lang,
      maxDurationSeconds: config.maxDurationSeconds,
      minRelevanceThreshold: config.minAccuracyThreshold,
      excludedVideoIds: combinedExcluded,
    });

    // If avoiding same-unit cross-tab duplication eliminated every viable candidate,
    // fall back to respecting only cross-unit exclusions so valid language coverage isn't lost.
    if (ranked.length === 0 && sameUnitChosenVideoIds.size > 0) {
      ranked = rankSubTopicCandidates({
        subTopic,
        candidates: rawList,
        language: lang,
        maxDurationSeconds: config.maxDurationSeconds,
        minRelevanceThreshold: config.minAccuracyThreshold,
        excludedVideoIds: baseExcluded,
      });
    }

    const existingForLang = matchedVideosByLang[lang] ?? null;
    const topNew = ranked[0] ?? null;

    if (topNew && (!existingForLang || compareScoredVideosDeterministic(topNew, existingForLang) < 0)) {
      matchedVideosByLang[lang] = topNew;
      sameUnitChosenVideoIds.add(topNew.video.externalVideoId);
    }
  }

  const matchedLanguages = Object.keys(matchedVideosByLang) as TargetLanguage[];
  if (matchedLanguages.length > 0) {
    const preferredOrder = config.targetLanguages.filter((l) => matchedVideosByLang[l]);
    const activeLanguage = (preferredOrder[0] ?? matchedLanguages[0]) as TargetLanguage;
    const primaryVideo = matchedVideosByLang[activeLanguage]!;
    return {
      kind: 'VIDEO_REEL',
      resolutionState: 'VideoAvailable',
      id: `reel_${subTopic.unitId}`,
      unitId: subTopic.unitId,
      pageNumber: subTopic.pageNumber,
      orderIndex: subTopic.orderIndex,
      subTopic,
      matchedVideosByLang,
      activeLanguage,
      primaryVideo,
    };
  }

  const statusesByLang = input.retrievalStatusByLang ?? {};
  const classification = classifyFallbackResolution(statusesByLang, Boolean(input.isPending));

  // Zero weak-video padding: emit a Smart Concept Fallback Card at the exact sequential slot
  return {
    kind: 'CONCEPT_FALLBACK_CARD',
    resolutionState: classification.resolutionState,
    failureCategory: classification.failureCategory,
    ...(Object.keys(statusesByLang).length > 0 ? { retrievalStatusesByLang: statusesByLang } : {}),
    id: `card_${subTopic.unitId}`,
    unitId: subTopic.unitId,
    pageNumber: subTopic.pageNumber,
    orderIndex: subTopic.orderIndex,
    subTopic,
    attemptedLanguages: [...config.targetLanguages],
    attemptedMaxDurationSeconds: config.maxDurationSeconds,
    reason: classification.reason,
  };
}

/**
 * Orders all sub-topics strictly by (pageNumber ASC, orderIndex ASC), enforces unique logical
 * feed positions and cross-unit video deduplication per language, and classifies each unit's
 * exact resolution state without popularity-based reordering.
 */
export function assembleSequentialFeed(input: {
  pages: PageUnit[];
  candidatesByUnitAndLang: Record<string, Record<string, VideoCandidateForScoring[]>>;
  config: SequentialCurationConfig;
  pageDiagnostics?: PageExtractionDiagnostic[];
  retrievalStatusByUnitAndLang?: Record<string, Record<string, UnitRetrievalStatus>>;
  pendingUnitIds?: ReadonlySet<string>;
}): SequentialSessionPlan {
  const orderedPages = [...input.pages]
    .sort((a, b) => a.pageNumber - b.pageNumber)
    .map((page) => ({
      ...page,
      subTopics: [...page.subTopics].sort((a, b) => a.orderIndex - b.orderIndex),
    }));

  const usedVideoIdsByLang: Record<string, Set<string>> = {};
  for (const lang of input.config.targetLanguages) {
    usedVideoIdsByLang[lang] = new Set<string>();
  }

  const seenUnitIds = new Set<string>();
  const items: SequentialFeedItem[] = [];
  for (const page of orderedPages) {
    for (const subTopic of page.subTopics) {
      if (seenUnitIds.has(subTopic.unitId)) continue;
      seenUnitIds.add(subTopic.unitId);

      const unitCandidates = input.candidatesByUnitAndLang[subTopic.unitId] ?? {};
      const unitStatuses = input.retrievalStatusByUnitAndLang?.[subTopic.unitId];
      const isPending = input.pendingUnitIds?.has(subTopic.unitId) ?? false;
      const item = evaluateSubTopicCandidates({
        subTopic,
        candidatesByLanguage: unitCandidates,
        config: input.config,
        excludedVideoIdsByLang: usedVideoIdsByLang,
        retrievalStatusByLang: unitStatuses,
        isPending,
      });
      if (item.kind === 'VIDEO_REEL') {
        for (const [lang, scored] of Object.entries(item.matchedVideosByLang)) {
          if (!usedVideoIdsByLang[lang]) usedVideoIdsByLang[lang] = new Set<string>();
          usedVideoIdsByLang[lang]!.add(scored.video.externalVideoId);
        }
      }
      items.push(item);
    }
  }

  return {
    config: input.config,
    pages: orderedPages,
    items,
    ...(input.pageDiagnostics ? { pageDiagnostics: input.pageDiagnostics } : {}),
    generatedAt: new Date().toISOString(),
  };
}

/**
 * Derives a backward-compatible SourceAnalysis summary from sequential PageUnit[] output
 * so existing Study Brief, Explore, and Legacy API consumers work seamlessly.
 */
export function deriveLegacySourceAnalysisFromPages(input: {
  title: string;
  pages: PageUnit[];
  language: 'en' | 'ar' | 'mixed';
  summary?: string;
  difficulty?: 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED';
}): SourceAnalysis {
  const allSubTopics = input.pages.flatMap((p) => p.subTopics);
  const mainTopics = Array.from(
    new Set(input.pages.flatMap((p) => p.mainTopics).map((t) => t.trim()).filter(Boolean)),
  );
  const topic = (mainTopics[0] || input.title || 'Study Topic').slice(0, 120);
  const subtopics = (
    mainTopics.length > 0 ? mainTopics : allSubTopics.map((u) => u.title)
  )
    .filter((s) => s.length >= 2)
    .slice(0, 6);
  const concepts = Array.from(new Set(allSubTopics.map((u) => u.title.trim()).filter((c) => c.length >= 2))).slice(
    0,
    10,
  );
  if (concepts.length < 2) {
    concepts.push(topic);
    if (concepts.length < 2) concepts.push(`${topic} fundamentals`);
  }

  const keywords = Array.from(
    new Set(
      allSubTopics
        .flatMap((u) => [...u.keywordsPrimary, ...u.keywordsEnglish])
        .map((k) => k.trim())
        .filter((k) => k.length >= 2),
    ),
  ).slice(0, 15);
  while (keywords.length < 3) {
    keywords.push(`${topic} ${keywords.length + 1}`);
  }

  const learningObjectives = Array.from(
    new Set(
      allSubTopics
        .map((u) => `${u.title}: ${u.conceptSummary}`.slice(0, 190))
        .filter((o) => o.length >= 8),
    ),
  ).slice(0, 6);
  const fallbackObjectives = [
    `Understand core principles of ${topic} clearly.`,
    `Apply key concepts of ${topic} to practical examples.`,
  ];
  for (const fallbackObj of fallbackObjectives) {
    if (learningObjectives.length >= 2) break;
    if (!learningObjectives.includes(fallbackObj)) {
      learningObjectives.push(fallbackObj);
    }
  }

  const rawQueries: Array<{ query: string; language: 'en' | 'ar'; conceptTarget: string }> = [];
  const seenQueryKeys = new Set<string>();
  const pushUniqueQuery = (queryText: string, language: 'en' | 'ar', conceptTarget: string) => {
    const trimmed = queryText.trim().slice(0, 120);
    if (trimmed.length < 3) return;
    const dedupKey = `${language}:${trimmed.toLowerCase()}`;
    if (seenQueryKeys.has(dedupKey)) return;
    seenQueryKeys.add(dedupKey);
    rawQueries.push({
      query: trimmed,
      language,
      conceptTarget: conceptTarget.slice(0, 80),
    });
  };

  for (const unit of allSubTopics) {
    for (const [lang, qList] of Object.entries(unit.searchQueries)) {
      const safeLang: 'en' | 'ar' = lang === 'ar' ? 'ar' : 'en';
      for (const q of qList) {
        if (rawQueries.length >= 4) break;
        pushUniqueQuery(q, safeLang, unit.title);
      }
      if (rawQueries.length >= 4) break;
    }
    if (rawQueries.length >= 4) break;
  }

  const fallbackQueryLang: 'en' | 'ar' = input.language === 'ar' ? 'ar' : 'en';
  const fallbackQueries =
    fallbackQueryLang === 'ar'
      ? [`${topic} شرح مبسط #shorts`, `${topic} ملخص سريع`]
      : [`${topic} explained simply #shorts`, `${topic} quick tutorial`];
  for (const fq of fallbackQueries) {
    if (rawQueries.length >= 2) break;
    pushUniqueQuery(fq, fallbackQueryLang, concepts[0]!);
  }

  const derivedSummary =
    input.summary && input.summary.trim().length >= 40
      ? input.summary.trim().slice(0, 1200)
      : allSubTopics
          .slice(0, 3)
          .map((u) => `${u.title}: ${u.conceptSummary}`)
          .join(' ')
          .slice(0, 1200) ||
        `Structured study guide covering ${topic} across ${input.pages.length} page(s) and key concepts.`;

  return {
    summary:
      derivedSummary.length >= 40
        ? derivedSummary
        : `${derivedSummary} Structured overview of ${topic} concepts and definitions.`,
    topic,
    subtopics: subtopics.length > 0 ? subtopics : [topic],
    concepts,
    keywords,
    learningObjectives,
    difficulty: input.difficulty ?? 'INTERMEDIATE',
    language: input.language,
    searchQueries: rawQueries.slice(0, 4),
  };
}

/**
 * Generates deterministic, concise, language-faithful Stage 1 short-explainer queries for a single sub-topic.
 * Sanitizes bullets/numbering, enriches ambiguous single-word titles with the parent topic,
 * simplifies academic slide headings, and builds smart hybrid Arabic queries for `ar`.
 */
export function buildTargetedSubTopicQueries(
  subTopic: SubTopicUnit,
  language: TargetLanguage,
  parentTopic?: string,
): string[] {
  const cleanTitle = sanitizeConceptTitle(subTopic.title);
  const simplified = simplifyAcademicHeadingToQueries(cleanTitle, {
    parentTopic,
    keywordsPrimary: subTopic.keywordsPrimary,
    keywordsEnglish: subTopic.keywordsEnglish,
  });

  const existing = subTopic.searchQueries[language] ?? [];
  const cleanedExisting = dedupeQueries(
    existing
      .map((q) => sanitizeSearchQuery(sanitizeConceptTitle(q, 80), language))
      .filter((q): q is string => Boolean(q)),
    3,
  );

  // If the title was ambiguous (single word) or an academic comparison/limitations heading,
  // prioritize the simplified context-enriched queries ahead of raw unenriched ones.
  const isAmbiguousOrAcademic =
    cleanTitle.split(/\s+/).length <= 1 ||
    /\b(vs\.?|versus|comparison|limitations|functional|overview|characteristics)\b/i.test(cleanTitle);

  if (!isAmbiguousOrAcademic && cleanedExisting.length >= 2) {
    return cleanedExisting.slice(0, 3);
  }

  const primaryKw = sanitizeConceptTitle(subTopic.keywordsPrimary[0] ?? cleanTitle);
  const engKw = sanitizeConceptTitle(
    subTopic.keywordsEnglish.find((kw) => detectTextLanguage(kw).latinRatio >= 0.45)?.trim() ??
      subTopic.keywordsEnglish[0]?.trim() ??
      cleanTitle,
  );
  const enriched = enrichAmbiguousConceptTitle(cleanTitle, {
    parentTopic,
    keywordsEnglish: subTopic.keywordsEnglish,
  });

  if (language === 'ar') {
    const arCore =
      detectTextLanguage(cleanTitle).arabicRatio >= 0.2
        ? cleanTitle
        : detectTextLanguage(primaryKw).arabicRatio >= 0.2
          ? primaryKw
          : enriched.arabicEquivalent ?? cleanTitle;
    const engSuffix =
      detectTextLanguage(enriched.coreEnglishConcept).latinRatio >= 0.45 &&
      !arCore.toLowerCase().includes(enriched.coreEnglishConcept.toLowerCase())
        ? ` ${enriched.coreEnglishConcept}`
        : detectTextLanguage(engKw).latinRatio >= 0.45 &&
            !arCore.toLowerCase().includes(engKw.toLowerCase())
          ? ` ${engKw}`
          : '';

    const candidates = [
      ...(isAmbiguousOrAcademic ? simplified.arHybrid : cleanedExisting),
      ...(isAmbiguousOrAcademic ? cleanedExisting : simplified.arHybrid),
      `شرح ${arCore}${engSuffix} بالعربي`,
      `ما هو ${enriched.coreEnglishConcept || arCore}`,
      `${arCore}${engSuffix} شرح قصير`,
    ]
      .map((q) => sanitizeSearchQuery(q, 'ar'))
      .filter((q): q is string => Boolean(q));

    return dedupeQueries(candidates, 3);
  }

  if (language === 'ru') {
    const ruCore =
      detectTextLanguage(cleanTitle).cyrillicRatio >= 0.2
        ? cleanTitle
        : detectTextLanguage(primaryKw).cyrillicRatio >= 0.2
          ? primaryKw
          : cleanTitle;
    const engSuffix =
      detectTextLanguage(engKw).latinRatio >= 0.45 &&
      !ruCore.toLowerCase().includes(engKw.toLowerCase())
        ? ` ${engKw}`
        : '';

    const candidates = [
      ...cleanedExisting,
      `${ruCore}${engSuffix} объяснение простыми словами`,
      `${ruCore} кратко #shorts`,
      `${ruCore} урок за 2 минуты`,
    ]
      .map((q) => sanitizeSearchQuery(q, 'ru'))
      .filter((q): q is string => Boolean(q));

    return dedupeQueries(candidates, 3);
  }

  const secondEng = subTopic.keywordsEnglish
    .slice(1)
    .map((kw) => sanitizeConceptTitle(kw))
    .find(
      (kw) =>
        detectTextLanguage(kw).latinRatio >= 0.45 &&
        kw.toLowerCase() !== engKw.toLowerCase(),
    );

  const candidates = [
    ...(isAmbiguousOrAcademic ? simplified.enFocused : cleanedExisting),
    ...(isAmbiguousOrAcademic ? cleanedExisting : simplified.enFocused),
    `${enriched.enrichedSearchTitle} explained simply`,
    `${engKw} explained simply #shorts`,
    `${secondEng ? `${engKw} ${secondEng}` : enriched.enrichedSearchTitle} quick explanation`,
  ]
    .map((q) => sanitizeSearchQuery(q, 'en'))
    .filter((q): q is string => Boolean(q));

  const deduped = dedupeQueries(candidates, 3);
  if (deduped.length > 0) return deduped;

  // Safe ASCII fallback if an Arabic-only sub-topic had no English keywords at all
  return [`${cleanTitle.slice(0, 48)} explained simply`.trim()];
}

/**
 * Stage 2 fallback helper: builds broadened / core parent-concept queries in the preferred language
 * when Stage 1 hybrid queries produce zero qualifying educational videos.
 */
export function buildBroadenedSubTopicQueries(
  subTopic: SubTopicUnit,
  language: TargetLanguage,
  parentTopic?: string,
): string[] {
  const cleanTitle = sanitizeConceptTitle(subTopic.title);
  const cleanParent = sanitizeConceptTitle(parentTopic ?? '', 56);
  const simplified = simplifyAcademicHeadingToQueries(cleanTitle, {
    parentTopic: cleanParent,
    keywordsPrimary: subTopic.keywordsPrimary,
    keywordsEnglish: subTopic.keywordsEnglish,
  });

  if (language === 'ar') {
    const candidates = [
      ...simplified.arBroadened,
      ...(cleanParent && detectTextLanguage(cleanParent).arabicRatio >= 0.2
        ? [`شرح ${cleanParent}`, `مفهوم ${cleanParent}`]
        : []),
      ...simplified.arHybrid.slice(1),
    ]
      .map((q) => sanitizeSearchQuery(q, 'ar'))
      .filter((q): q is string => Boolean(q));
    return dedupeQueries(candidates, 3);
  }

  if (language === 'ru') {
    const candidates = [
      cleanParent ? `${cleanTitle} ${cleanParent} объяснение` : `${cleanTitle} объяснение`,
      `что такое ${cleanTitle}`,
    ]
      .map((q) => sanitizeSearchQuery(q, 'ru'))
      .filter((q): q is string => Boolean(q));
    return dedupeQueries(candidates, 3);
  }

  const candidates = [
    ...simplified.enBroadened.map((q) => `${q} explained`),
    ...simplified.enFocused,
    ...(cleanParent ? [`${cleanParent} ${cleanTitle} explained`] : []),
  ]
    .map((q) => sanitizeSearchQuery(q, 'en'))
    .filter((q): q is string => Boolean(q));
  return dedupeQueries(candidates, 3);
}

/**
 * Stage 3 cross-language fallback helper: builds focused English YouTube educational queries
 * when preferred non-English Stages 1 & 2 return zero qualifying videos.
 */
export function buildEnglishFallbackSubTopicQueries(
  subTopic: SubTopicUnit,
  parentTopic?: string,
): string[] {
  const cleanTitle = sanitizeConceptTitle(subTopic.title);
  const cleanParent = sanitizeConceptTitle(parentTopic ?? '', 56);
  const simplified = simplifyAcademicHeadingToQueries(cleanTitle, {
    parentTopic: cleanParent,
    keywordsPrimary: subTopic.keywordsPrimary,
    keywordsEnglish: subTopic.keywordsEnglish,
  });
  const enriched = enrichAmbiguousConceptTitle(cleanTitle, {
    parentTopic: cleanParent,
    keywordsEnglish: subTopic.keywordsEnglish,
  });
  const engKw = subTopic.keywordsEnglish
    .map((k) => sanitizeConceptTitle(k))
    .find((k) => detectTextLanguage(k).latinRatio >= 0.45);

  const candidates = [
    ...simplified.enFocused,
    `${enriched.enrichedSearchTitle} explained`,
    ...(engKw ? [`What is ${engKw}`, `${engKw} tutorial`] : []),
    ...simplified.enBroadened.map((q) => `${q} explained`),
  ]
    .map((q) => sanitizeSearchQuery(q, 'en'))
    .filter((q): q is string => Boolean(q));

  return dedupeQueries(candidates, 3);
}
